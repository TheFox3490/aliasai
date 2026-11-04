"""Index every preserved research WAV and build a self-contained offline player."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import re
import struct
import sys
from urllib.parse import quote, unquote
import wave
import zipfile
from analysis import build_analysis
from quality import metrics

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
BASE = ROOT / 'audio-examples'
OUT = BASE / 'comparison'
REPORT = ROOT / 'docs/research/2026-11-04-tts-gallery.json'
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)

MODELS = [
    ('omni', 'OmniVoice', 'Наиболее удачное звучание среди проверенных вариантов, но медленный синтез.', 'omnivoice-cpu'),
    ('qwen06', 'Qwen3-TTS · 0.6B', 'Хорош на простом русском тексте; ошибки в RTX и дробях.', 'qwen3-tts-benchmark-20261102'),
    ('qwen17', 'Qwen3-TTS · 1.7B', 'Увеличение размера модели не решило проблему числительных.', 'qwen3-tts-1.7b-20261103'),
    ('silero', 'Silero · v5_6_ru', 'Быстрый, но роботизированный; латиница и числа требуют подготовки.', 'silero-tts-v5_6-ru'),
    ('moss', 'MOSS-TTS-Nano', 'Выраженный английский акцент; ошибки в числительных.', 'moss-tts-nano-onnx'),
    ('cosy', 'CosyVoice3', 'Обычный текст звучит приемлемо; дроби и числа нестабильны.', 'cosyvoice3-local'),
    ('chatter', 'Chatterbox · V3', 'Воспринимается китайский акцент; числительные искажены.', 'chatterbox-multilingual-v3'),
    ('vox', 'VoxCPM2', 'Числительные часто звучат неразборчиво.', 'voxcpm2-local'),
]
TITLES = {'short': 'Компас · короткая реплика', 'hardware': 'RTX 3070 / 4070 · 8 ГБ',
          'numbers': '2026 · 12 · 25% · 3,14 секунды', 'iphone': 'iPhone · GitHub · TypeScript',
          'docker': 'Docker · контейнеризация', 'gaming': 'Half-Life · Valve · Steam Deck'}

def load(p):
    return json.loads(p.read_text(encoding='utf-8-sig'))

def sha(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def text(value):
    return value if isinstance(value, str) else ''

def norm(value):
    # Only whitespace: punctuation, Latin and numbers are never normalized away.
    return re.sub(r'\s+', ' ', value).strip()

def walk(value, inherited=None):
    if isinstance(value, dict):
        merged = dict(inherited or {})
        merged.update(value)
        yield merged
        parent = {k: merged[k] for k in ('text', 'originalText', 'seed', 'voice', 'threads', 'device', 'dtype', 'environment', 'parameters', 'case') if k in merged}
        for key, child in value.items():
            if key not in ('command', 'files', 'sha256', 'environment', 'reference', 'sources', 'preservation', 'options', 'modelLock', 'modelFiles'):
                yield from walk(child, parent)
    elif isinstance(value, list):
        for child in value:
            yield from walk(child, inherited)

def media_path(value, source):
    if not isinstance(value, str) or not value.lower().endswith('.wav'):
        return None
    value = value.replace('\\', '/')
    p = Path(value)
    choices = [p] if p.is_absolute() else [ROOT / p, source.parent / p]
    for target in choices:
        if target.is_file() and target.resolve().is_relative_to(BASE.resolve()):
            return target.resolve()
    return None

def command_value(row, flag):
    command = row.get('command', [])
    if flag in command and command.index(flag) + 1 < len(command):
        return command[command.index(flag) + 1]
    return None

def model_id(folder):
    for prefix, identifier in [('qwen3-tts-1.7', 'qwen17'), ('qwen3-', 'qwen06'), ('silero-', 'silero'),
                               ('omnivoice-', 'omni'), ('moss-', 'moss'), ('cosyvoice', 'cosy'),
                               ('chatterbox-', 'chatter'), ('voxcpm2-', 'vox')]:
        if folder.startswith(prefix):
            return identifier
    raise ValueError('Unclassified model folder: ' + folder)

def wav_info(path):
    try:
        with wave.open(str(path), 'rb') as f:
            return f.getframerate(), f.getnchannels(), f.getnframes() / f.getframerate()
    except wave.Error:
        # Float WAVs are also preserved; wave in Python 3.12 supports PCM only.
        with path.open('rb') as f:
            assert f.read(4) == b'RIFF'; f.read(4); assert f.read(4) == b'WAVE'
            rate = channels = alignment = size = None
            while block := f.read(8):
                name, length = struct.unpack('<4sI', block)
                if name == b'fmt ':
                    header = f.read(length)
                    fmt, channels, rate, _, alignment, _ = struct.unpack('<HHIIHH', header[:16])
                    assert fmt in (1, 3, 65534)
                elif name == b'data':
                    size = length; f.seek(length, 1)
                else:
                    f.seek(length, 1)
                if length % 2: f.seek(1, 1)
            assert rate and channels and alignment and size is not None
            return rate, channels, size / alignment / rate

def number(*values):
    return next((float(v) for v in values if isinstance(v, (int, float)) and not isinstance(v, bool)), None)

def make_record(path, candidate, digest, normalization):
    row, source = candidate if candidate else ({}, None)
    folder = path.relative_to(BASE).parts[0]
    case = row.get('case', {})
    case = case if isinstance(case, dict) else {}
    params = row.get('parameters', {}) or {}
    env = row.get('environment', {}) or {}
    timing = row.get('timing', {}) or {}
    recorded_input = row.get('input', {}) if isinstance(row.get('input'), dict) else {}
    original = text(case.get('rawText')) or text(row.get('text')) or text(case.get('text')) or text(row.get('originalText')) or text(recorded_input.get('rawText')) or text(command_value(row, '-p'))
    actual_input = text(row.get('text')) or text(case.get('text')) or text(recorded_input.get('effectiveText')) or original
    prepared = text(row.get('effectiveText')) or text(row.get('normalizedText'))
    if not prepared and isinstance(row.get('preparedTexts'), list):
        prepared = ' '.join(v for v in row['preparedTexts'] if isinstance(v, str))
    if digest in normalization:
        prepared = normalization[digest]
    identifier = path.stem
    history = folder in ('qwen3-tts-voice-parity', 'qwen3-tts-voice-check', 'qwen3-tts-0.6b-customvoice-llamacpp-cpu') or identifier.startswith(('probe-', 'native-cpu-'))
    chunk = '-chunks' in path.parent.name
    copy = '.jobs' in path.parts
    technical = chunk or any(v in identifier for v in ('from-python', 'from-native', 'prefill', 'probe', 'prefix6s'))
    if chunk:
        # A fragment inherits context only; full-utterance ASR/timers never apply.
        parent_id = path.parent.name.removesuffix('-chunks')
        parent = load(path.parent.parent / (parent_id + '.json'))
        original = parent['text']; actual_input = original; params = parent['parameters']; prepared = ''
        row = {}; env = {}; timing = {}; source = path.parent.parent / (parent_id + '.json')
    if identifier.endswith('-prefix6s'):
        source = path.with_name(identifier.removesuffix('-prefix6s') + '.json')
        parent = load(source)
        original = actual_input = parent['case']['text']
        row = {}; env = {}; timing = {}; params = {}
    if not original:
        companion = path.with_suffix('.txt')
        if companion.exists(): original = actual_input = companion.read_text(encoding='utf-8-sig')
    seed = params.get('seed', row.get('seed', env.get('seed', command_value(row, '--seed'))))
    voice = next((v for v in (params.get('voice'),row.get('voice'),row.get('speaker'),env.get('voice'),command_value(row,'--tts-voice')) if isinstance(v,str) and v), None)
    if not voice and model_id(folder) in ('omni', 'cosy', 'chatter', 'vox'):
        voice = 'Синтетический Aiden' if row.get('reference') or model_id(folder) != 'omni' else None
    backend = params.get('backend') or params.get('device') or env.get('device')
    engine = text(row.get('engine'))
    combined = (identifier + ' ' + engine).lower()
    if not backend:
        if 'vulkan' in combined: backend = 'Vulkan'
        elif 'cpu' in combined or 'python' in combined or model_id(folder) in ('silero','moss'): backend = 'CPU'
    if not backend and command_value(row, '-ngl') is not None:
        backend = 'CPU' if str(command_value(row, '-ngl')) == '0' else 'Vulkan'
    backend = {'cpu':'CPU','vulkan':'Vulkan'}.get(backend,backend)
    precision = params.get('precision') or params.get('dtype') or params.get('generatorWeightType') or env.get('dtype')
    precision = {'float32':'FP32','float16':'F16','bfloat16':'BF16','f16':'F16','q8_0':'Q8_0'}.get(precision,precision)
    if not precision and model_id(folder) == 'qwen06' and ('native' in combined or 'vulkan' in combined): precision = 'Q8 / F16–F32'
    steps = params.get('steps', params.get('num_inference_steps'))
    threads = params.get('threads', row.get('threads', env.get('threads', command_value(row, '-t'))))
    synth = number(row.get('synthesisSeconds'), timing.get('synthesisSeconds'))
    time_label = 'Синтез'
    if synth is None and number(timing.get('synthesisMs')) is not None: synth = timing['synthesisMs'] / 1000
    if synth is None and number(row.get('synthesisAndSaveSeconds')) is not None:
        synth = row['synthesisAndSaveSeconds']; time_label = 'Синтез + WAV'
    wall = number(row.get('wallSeconds'), row.get('elapsedSeconds'))
    if chunk: synth = wall = None
    rate, channels, duration = wav_info(path)
    expected = (row.get('wav') or {}).get('sha256') if isinstance(row.get('wav'), dict) else None
    expected = expected or row.get('wavSha256') or row.get('sha256')
    if expected: assert expected == digest, f'Metadata SHA mismatch: {path}'
    transformed = norm(actual_input) != norm(original) or bool(params.get('normalizeText'))
    if transformed:
        preparation = 'Кириллица / подготовленный текст' if norm(actual_input) != norm(original) else 'Штатная нормализация'
    else: preparation = 'Исходный текст'
    kind = 'chunk' if chunk else 'copy' if copy else 'technical' if technical else 'history' if history else 'sample'
    repeat = 'repeat' in identifier
    profile = ' · '.join(str(v) for v in (backend, precision, voice, f'{steps} шагов' if steps else None,
                        f'{rate/1000:g} кГц', f'{threads} потоков' if threads else None, f'seed {seed}' if seed is not None else None,
                        'повтор' if repeat else None) if v)
    if params.get('perfMode') == 'flash_attention': profile += ' · Flash Attention'
    if model_id(folder)=='cosy' and row.get('nativeLockSha256')==sha(ROOT/'ml/cosyvoice-tts/native-cpu-lock.json'):
        profile += ' · CPU portable'
    if text(row.get('profile')): profile = row['profile'] + ' · ' + profile
    if not profile: profile = identifier
    note = ''
    if history and folder.endswith('llamacpp-cpu'): note = 'Ранняя сборка до исправления sampler/conditioning. Не характеризует финальный движок.'
    if technical: note = 'Технический контроль / декодирование: не обычный end-to-end синтез.'
    if chunk: note = 'Часть потокового вывода. Время и расшифровка целой реплики к ней не относятся.'
    if identifier.endswith('-prefix6s'): note = 'Первые 6 секунд исходной реплики для диагностики ASR. Это обрезанный фрагмент, не полный синтез.'
    if copy: note = 'Рабочая копия WAV из .jobs; параметры относятся к тому же сохранённому аудио.'
    return {'id': path.relative_to(BASE).as_posix(), 'model': model_id(folder), 'sourceFolder': folder,
            'name': identifier, 'text': original, 'inputText': actual_input, 'preparedText': prepared,
            'profile': profile, 'backend': text(backend), 'precision': precision, 'voice': voice,
            'steps': steps, 'threads': threads, 'seed': seed, 'kind': kind, 'repeat': repeat,
            'preparation': preparation, 'transformed': transformed, 'note': note,
            'synthesisSeconds': synth, 'timeLabel': time_label, 'wallSeconds': wall,
            'timingNote': text(row.get('timingNote')) or ('Ранний контроль; границы измерения уточняйте в исходных метаданных.' if history else ''),
            'rtf': number(row.get('realTimeFactor'), timing.get('realTimeFactor')) if not chunk else None,
            'duration': duration, 'sampleRate': rate, 'channels': channels, 'sha256': digest,
            'url': '../' + quote(path.relative_to(BASE).as_posix(), safe='/'),
            'metadata': '../../' + quote(source.relative_to(ROOT).as_posix(), safe='/') if source else None,
            'asr': []}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', action='store_true', help='Also export a portable player + every WAV + linked metadata')
    args = parser.parse_args()
    OUT.mkdir(exist_ok=True)
    paths = sorted(p.resolve() for p in BASE.rglob('*.wav') if not p.is_relative_to(OUT))
    before = {p: sha(p) for p in paths}
    candidates, by_hash, asrs, normalization = {}, {}, [], {}
    sources = sorted(BASE.rglob('*.json')) + [ROOT / 'docs/research/2026-11-03-omnivoice-local-tts.json']
    for p in sources:
        if p.is_relative_to(OUT) or p.name in ('preservation.json', 'catalog.json'): continue
        data = load(p)
        is_asr = any(w in p.name for w in ('asr', 'whisper', 'gigaam'))
        if is_asr:
            if p.name in ('asr-diagnostics.json', 'gigaam-diagnostics.json'): continue  # Windowed diagnostics are not full-WAV transcripts.
            groups = [(key, data[key]) for key in ('gigaam', 'whisper') if isinstance(data.get(key), list)]
            if isinstance(data.get('results'), list):
                groups.append(('whisper' if 'whisper' in p.name or 'whisper' in str(data.get('model','')).lower() or p.name == 'corrected-asr-check.json' else 'gigaam', data['results']))
            for kind, entries in groups:
                for r in entries:
                    recognized = r.get('recognizedText', r.get('text'))
                    if not isinstance(recognized, str): continue
                    actual_kind = 'whisper' if 'whisper' in str(r.get('environment', {}).get('modelRepository','')).lower() else kind
                    asrs.append({'kind': actual_kind, 'text': recognized, 'sha': r.get('sha256') or r.get('wavSha256'),
                                 'id': r.get('id') or r.get('requestId'), 'folder': p.parent.name, 'source': p.relative_to(ROOT).as_posix()})
            continue
        if p.name.startswith('text-normalization') and p.suffix=='.json':
            for r in data.get('cases', []):
                if r.get('wavSha256') and r.get('normalizerCalls'):
                    normalization[r['wavSha256']] = ' '.join(text(c.get('sentence')) for c in r['normalizerCalls'])
        for row in walk(data):
            wav = row.get('wav', {})
            wav = wav if isinstance(wav, dict) else {}
            target = next((v for v in (media_path(wav.get('path'), p), media_path(row.get('audioPath'),p), media_path(row.get('path'),p)) if v), None)
            if not target and p.with_suffix('.wav').resolve() in before: target = p.with_suffix('.wav').resolve()
            if not target and p.name.endswith('.wav.json') and p.with_suffix('').resolve() in before: target = p.with_suffix('').resolve()
            digest = wav.get('sha256') or row.get('wavSha256') or row.get('sha256')
            score = len(set(row) & {'case','parameters','timing','text','synthesisSeconds','environment','command'}) + (20 if wav.get('path') else 0)
            if target and target in before and (target not in candidates or score > candidates[target][0]):
                candidates[target] = (score, row, p)
            if isinstance(digest,str) and len(digest)==64 and (digest not in by_hash or score > by_hash[digest][0]):
                by_hash[digest] = (score, row, p)
    rows = []
    for p in paths:
        match = candidates.get(p) or by_hash.get(before[p])
        candidate = (match[1], match[2]) if match else None
        rows.append(make_record(p, candidate, before[p], normalization))
    variation = ROOT / 'docs/research/2026-11-02-qwen-tts-voice-variation.json'
    if variation.exists():
        audit = load(variation)
        r = next(r for r in rows if r['id']=='qwen3-tts-voice-check/01-python-short-aiden.wav')
        assert r['sha256'] == audit['pythonSeed42']['sha256']
        r['text'] = r['inputText'] = audit['matchedText']
    known = {}
    baseline_path=ROOT/'artifacts/tts-completion/preservation.json'
    baseline=load(baseline_path) if baseline_path.exists() else None
    prior_completion=ROOT/'docs/research/2026-11-04-tts-completion.json'
    known_new={r['id'] for r in load(prior_completion).get('newRecords',[])} if baseline is None and prior_completion.exists() else None
    for file in ('ml/tts/benchmark-cases.json','ml/tts/number-probes.json'):
        for case in load(ROOT / file)['cases']:
            if case['id'] in TITLES: known[norm(case['text'])] = (case['id'], TITLES[case['id']])
    phrases = {}
    for row in rows:
        is_new=('audio-examples/'+row['id'] not in baseline) if baseline is not None else (row['id'] in known_new if known_new is not None else None)
        row['measurementSeries']='Дополнение 04.11.2026' if is_new else ('Сохранён ранее' if is_new is False else None)
        key = norm(row['text'])
        identifier, title = known.get(key, ('phrase-' + hashlib.sha256(key.encode()).hexdigest()[:10], key[:80] or 'Текст не сохранён'))
        row['phrase'] = identifier
        phrases[identifier] = {'id': identifier, 'title': title, 'text': row['text']}
        matches = [a for a in asrs if (a['sha'] and a['sha'] == row['sha256']) or (not a['sha'] and a['folder']==row['sourceFolder'] and a['id']==row['name'])]
        matches.sort(key=lambda a: a['source'] != 'audio-examples/completion-asr/asr-results.json')
        seen = set()
        for a in matches:
            k = a['kind'], a['text']
            if k not in seen:
                entry = {k:a[k] for k in ('kind','text','source')}
                entry['controlled'] = a['source'] == 'audio-examples/completion-asr/asr-results.json'
                entry['metrics'] = metrics(row['text'],a['text']) if row['kind']=='sample' else None
                row['asr'].append(entry); seen.add(k)
    assert len({r['id'] for r in rows}) == len(paths)
    assert all(sha(p) == before[p] for p in paths), 'WAV changed during catalog build'
    order = list(TITLES)
    data = {'version': 1, 'date': '2026-11-04', 'models': [{'id': i,'name': n,'feedback': f,'page': '../'+d+'/index.html' if (BASE/d/'index.html').exists() else None} for i,n,f,d in MODELS],
            'phrases': sorted(phrases.values(), key=lambda p: (order.index(p['id']) if p['id'] in order else 100, p['title'])),
            'records': rows, 'coverage': {'wavFiles': len(paths), 'models': len({r['model'] for r in rows}),
            'phrases': len(phrases), 'withText': sum(bool(r['text']) for r in rows), 'withAsr': sum(bool(r['asr']) for r in rows),
            'kinds': {k:sum(r['kind']==k for r in rows) for k in ('sample','history','technical','chunk','copy')}},
            'note': 'All preserved WAV files included. Grouping uses source text and explicit rawText for prepared variants; no number/punctuation normalization. ASR and historical timings do not rank perceived quality. Existing audio unchanged.'}
    data['analysis'] = build_analysis(rows, load(HERE/'releases.json'))
    payload = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    (OUT/'catalog.json').write_text(payload, encoding='utf-8')
    REPORT.write_text(payload, encoding='utf-8')
    template = (HERE/'player.html').read_text(encoding='utf-8')
    embedded = json.dumps(data, ensure_ascii=False).replace('<','\\u003c').replace('\u2028','\\u2028').replace('\u2029','\\u2029')
    page = template.replace('/*__CSS__*/', (HERE/'player.css').read_text(encoding='utf-8')).replace('/*__DATA__*/', embedded).replace('/*__JS__*/', (HERE/'statistics.js').read_text(encoding='utf-8')+'\n'+(HERE/'player.js').read_text(encoding='utf-8'))
    (OUT/'index.html').write_text(page, encoding='utf-8')
    (BASE/'index.html').write_text('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=comparison/index.html"><a href="comparison/index.html">Общий плеер TTS</a>', encoding='utf-8')
    if args.zip:
        portable = copy.deepcopy(data)
        # This package has its own complete comparison; avoid links to old pages
        # whose ancillary diagnostics depend on other project folders.
        for model in portable['models']: model['page'] = None
        portable_json = json.dumps(portable,ensure_ascii=False,indent=2)+'\n'
        portable_embed = json.dumps(portable,ensure_ascii=False).replace('<','\\u003c').replace('\u2028','\\u2028').replace('\u2029','\\u2029')
        portable_html = page.replace(embedded, portable_embed)
        destination = ROOT/'artifacts/aliasai-tts-gallery.zip'
        metadata = {(OUT / unquote(r['metadata'])).resolve() for r in rows if r['metadata']}
        metadata.update((ROOT/a['source']).resolve() for r in rows for a in r['asr'])
        metadata.update((HERE/name).resolve() for name in ('cohorts.json','canonical-cases.json','releases.json'))
        metadata.update(p.resolve() for p in (BASE/'silero-tts-v5_6-ru').glob('text-normalization*.json'))
        assert all(p.is_relative_to(ROOT) and p.is_file() for p in metadata)
        with zipfile.ZipFile(destination,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as archive:
            prefix = 'AliasAI-TTS/'
            archive.writestr(prefix+'index.html','<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=audio-examples/comparison/index.html"><a href="audio-examples/comparison/index.html">Открыть общий плеер</a>')
            archive.writestr(prefix+'audio-examples/comparison/index.html',portable_html)
            archive.writestr(prefix+'audio-examples/comparison/catalog.json',portable_json)
            archive.writestr(prefix+'README.txt',f'Распакуйте всю папку, затем откройте index.html в браузере.\nВнутри 8 моделей и все {len(paths)} сохранённых WAV, включая историю/фрагменты/копии.\nPython, Node.js и сервер не нужны. Не перемещайте HTML отдельно от папок аудио.\nРасшифровки ASR не являются оценкой естественности речи; историческая скорость измерена при разных условиях.\n')
            for p in sorted(set(paths)|metadata):
                archive.write(p,prefix+p.relative_to(ROOT).as_posix())
        with zipfile.ZipFile(destination) as archive:
            assert archive.testzip() is None
            assert sum(n.endswith('.wav') for n in archive.namelist()) == len(paths)
            for p in paths:
                assert hashlib.sha256(archive.read('AliasAI-TTS/'+p.relative_to(ROOT).as_posix())).hexdigest() == before[p]
        print('PORTABLE '+str(destination.stat().st_size)+' bytes')
    print(json.dumps(data['coverage'], ensure_ascii=False))

if __name__ == '__main__':
    main()
