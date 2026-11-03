"""Verify official V3 WAVs and render comparisons with earlier local TTS."""
import hashlib
import html
import json
from pathlib import Path
import wave

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
FOLDER = ROOT / 'audio-examples/chatterbox-multilingual-v3'
REPORT = ROOT / 'docs/research/2026-11-03-chatterbox-multilingual-v3'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_wav(row):
    path = ROOT / row['wav']['path']
    assert sha(path) == row['wav']['sha256']
    with wave.open(str(path), 'rb') as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, 24000)
        assert abs(audio.getnframes() / 24000 - row['wav']['durationSeconds']) < .001


def main():
    config = load(HERE / 'cases.json')
    rows = []
    for case in config['cases']:
        assert case['text'] == next(item['text'] for item in load(ROOT / case['source'])['cases'] if item['id'] == case['id'])
        for seed in case['seeds']:
            identifier = f'python-v3-s{seed}-{case["id"]}'
            row = load(FOLDER / (identifier + '.json'))
            assert row['valid'] and row['case'] == case and row['text'] == case['text'] and row['seed'] == seed
            assert row['parameters'] == config['parameters']
            for field, file in (('modelLockSha256', 'model-lock.json'), ('sourceLockSha256', 'source-lock.json'), ('configSha256', 'cases.json'), ('runtimeLockSha256', 'uv.lock')):
                assert row[field] == sha(HERE / file)
            assert row['generation']['finishReason'] == 'eos'
            assert row['generation']['lastToken'] == row['generation']['eosToken'] == 6562
            assert row['environment']['device'] == 'cpu' and row['environment']['dtype'] == 'float32' and row['environment']['t3Model'] == 'v3'
            assert row['environment']['watermarker'] == 'PerthImplicitWatermarker'
            check_wav(row)
            assert sha(FOLDER / (identifier + '.txt')) == hashlib.sha256(case['text'].encode('utf-8')).hexdigest()
            rows.append(row)
    model = load(HERE / 'model-lock.json')
    for name, entry in model['files'].items():
        assert sha(ROOT / model['directory'] / name) == entry['sha256']
    sources = load(HERE / 'source-lock.json')
    for source in sources.values():
        for name, digest in source['files'].items():
            assert sha(ROOT / source['directory'] / name) == digest
    aux = load(HERE / 'aux-lock.json')
    for name, digest in aux['files'].items():
        assert sha(ROOT / name) == digest
    asr = load(FOLDER / 'asr-results.json')
    for kind in ('gigaam', 'whisper'):
        assert {item['id'] for item in asr[kind]} == {item['id'] for item in rows}
        for item in asr[kind]:
            assert item['sha256'] == next(row['wav']['sha256'] for row in rows if row['id'] == item['id'])
    preserved = load(FOLDER / 'preservation.json')
    for name, digest in preserved['sha256'].items():
        assert sha(ROOT / name) == digest
    cosy = load(ROOT / 'docs/research/2026-11-03-cosyvoice3-local.json')
    omni = load(ROOT / 'docs/research/2026-11-03-omnivoice-local-tts.json')
    qwen = load(ROOT / 'docs/research/2026-11-03-qwen-tts-1.7b.json')
    cosys = [row for row in cosy['results'] if row['parameters']['backend'] == 'vulkan']
    omnirefs = [row for row in omni['results'] if row['id'] in {'native-f16-fa-bench-n32-short', 'native-f16-fa-bench-n32-iphone', 'native-f16-fa-listening-n32-hardware', 'native-f16-fa-listening-n8-hardware', 'native-f16-fa-listening-n8-numbers'}]
    for row in cosys + omnirefs + qwen['results']:
        check_wav(row)
        case_id = row['case']['id'] if isinstance(row['case'], dict) else row['case']
        assert row['text'] == next(case['text'] for case in config['cases'] if case['id'] == case_id)
    method = [
        'Official pinned Chatterbox Multilingual V3 from_local(...,device=cpu,t3_model=v3), Russian ru. Default upstream is V2; it is explicitly overridden. FP32/eight threads/interop1, resident model, all checkpoint weights unmodified. Installed mtl_tts.py matches the pinned source SHA.',
        'Separate uv environment: official dependencies with CPU torch/torchaudio2.6, transformers5.2, numpy1.26. Source/Perth master references replaced by pinned GitHub snapshots; no previous environment/model/runtime modified.',
        'Exact prior API input texts. Official punc_norm/lowercase/NFKD/[ru] token preparation is preserved and recorded. Optional russian_text_stresser availability is recorded; no extra LLM/dictionary number expansion added. Built-in Russian stress helper falls back unchanged if its optional package is unavailable.',
        'Same previous SYNTHETIC Russian Qwen Aiden reference as Omni/Cosy; not a human recording. Reference conditionals prepared once. Compass target matches the reference transcript and is a cloning/repeat control; other five texts differ.',
        'Defaults exaggeration0.5, CFG0.5, temperature0.8, repetition1.2, min_p0.05, top_p1, max1000speech tokens. Six texts plus a short repeat and additional hardware/numbers seed43; all attempts retained. Same seeds across different model families do not imply paired acoustic outputs.',
        'T3 output must end in actual EOS6562 before codec decoding is accepted. Unmodified generate performs its final40ms-token trim and genuine Perth watermark. Wrappers measure T3/S3Gen/watermark only; no sampling/model changes. No manual pitch/tempo/volume processing.',
        'Synthesis includes default preprocessing/T3/S3Gen/trim/Perth. Imports/model loading/reference conditioning separately measured. Whole-WAV API only; streaming TTFA and physical playback latency not measured. Background/power/temperature uncontrolled; historical timings are descriptive, not a clean model speed ranking.',
        'ASR only after TTS: full WAV/no text hints, pinned GigaAM CTC INT8 and independent Whisper small INT8 beam5. Transcripts do not certify accent/prosody/voice identity/fraction grammar. User listening decides.',
        'Existing audio.cpp v0.9.3 Chatterbox tokenizer explicitly rejects ru; no unsupported native Russian fallback was used. No app integration, paid model calls or reading remote-api.txt.'
    ]
    method.append('Official constructor also creates an unused Chinese segmenter. Its initial34.57MB spacy_ontonotes download is pinned to the hash published by spacy_pkuseg and copied into a model-local cache, with a pinned Cangjie HF snapshot for future offline startup. The initial Cangjie mapping warning affected only Chinese initialization, not ru processing. No Chinese segmentation is used on Russian text.')
    data = {'date': '2026-11-03', 'model': 'Chatterbox Multilingual V3', 'modelLock': model,
            'sources': {name: {'repository': item['repository'], 'revision': item['revision'], 'files': len(item['files'])} for name, item in sources.items()},
            'sourceLockSha256': sha(HERE / 'source-lock.json'), 'runtimeLockSha256': sha(HERE / 'uv.lock'),
            'auxiliaryLock': aux,
            'config': config, 'results': rows, 'asr': asr, 'methodology': method,
            'previousFilesVerified': len(preserved['sha256']),
            'assessment': {'source': 'Timings/transcript inspection; no human listening by agent.',
                           'userFeedback': 'Rejected after listening: perceived Chinese accent and Chinese-like numbers. Explicit ru/V3 and Russian synthetic reference verified; multilingual pronunciation mixing is a hypothesis, not an established cause.'}}
    findings = [
        'Official V3/ru CPU FP32 completes all nine attempts with real EOS. Requests38.63-148.13s for4.36-12.20s audio, RTF8.86-12.14. Imports19.58s, model load30.34s and reference preparation27.60s are additional one-time lifecycle stages.',
        'Both ASR strongly distort RTX/model numbers/8GB in both seeds, and2026/12/25/3.14 in both number seeds. Several numerical fragments become foreign-sounding/nonword strings. No reliable raw Russian number reading demonstrated.',
        'Compass and its repeat are recovered well. Docker becomes докор/доктор in the transcripts. iPhone is altered; GitHub/TypeScript and Half-Life/Valve/Steam Deck are clearer in normalized Whisper, while GigaAM retains phonetic changes. These transcripts are not an agent listening verdict.',
        'Short/repeat WAV hashes match, confirming repeatability for this same-seed control. The short text is also the reference transcript and must not be treated as an unseen-language quality test.',
        'This is the official default ru path without the optional russian_text_stresser package; no model-wide quality ceiling or comparison with that optional stress frontend is claimed. User rejected these samples after listening; OmniVoice remains their quality reference.'
    ]
    data['assessment']['findings'] = findings
    REPORT.with_suffix('.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# Chatterbox Multilingual V3: официальный CPU FP32', '',
             'Отдельный опыт без интеграции в приложение. Явный выбор V3/ru, общие исходные тексты и синтетический русский reference.', '',
             '| Образец | Аудио,с | Синтез,с | RTF | T3,с | S3Gen,с | Perth,с |', '|---|---:|---:|---:|---:|---:|---:|']
    for row in rows:
        g = row['generation']
        lines.append(f'| {row["id"]} | {row["wav"]["durationSeconds"]:.2f} | {row["synthesisSeconds"]:.2f} | {row["realTimeFactor"]:.2f} | {g["t3Seconds"]:.2f} | {g["s3genSeconds"]:.2f} | {g["watermarkSeconds"]:.2f} |')
    lines += ['', 'RTF меньше1 — быстрее воспроизведения. Импорты/загрузка/conditionals отдельно сохранены в lifecycle, не скрыты в RTF. '
              'Фон/питание/температура не фиксировались; сравнение со старыми измерениями описательное.', '',
              'Пользователь после прослушивания отверг Chatterbox: воспринимает китайский акцент и китайское произношение чисел. '
              'Параметры V3/ru и русский reference подтверждены. Смешение произношения мультиязычной моделью — гипотеза; причина не установлена.', '',
              '## Наблюдения по ASR', '',
              'Обе ASR сильно искажают RTX/номера/8ГБ у обоих seed и2026/12/25/3,14 в обоих числовых примерах. '
              'Часть чисел передаётся иноязычными или несловесными фрагментами. Надёжное чтение исходных русских чисел в этой конфигурации не показано.', '',
              'Компас и повтор распознаются хорошо, их WAV побитово одинаковы. Docker передаётся как «докор»/«доктор»; iPhone искажается. '
              'Whisper нормализует часть английских имён, GigaAM сохраняет фонетические отличия. Произношение/акцент оценивает пользователь, агент не слушал аудио как человек.', '',
              'Пробы используют стандартные upstream dependencies без optional russian_text_stresser. Это граница проверенной конфигурации, '
              'не утверждение о максимальном качестве модели с любым frontend/настройками.', '',
              '## Методика', ''] + ['- ' + note for note in method]
    lines += ['', f'Проверены EOS всех{len(rows)}WAV,PCM16mono24kHz/SHA/точный TXT; ASR-проверок{2*len(rows)}. Старых файлов сохранено{len(preserved["sha256"])}.', '', '## Расшифровки', '']
    for row in rows:
        lines += ['### ' + row['id'], '', row['text'], '']
        if row['effectiveText'] != row['text']:
            lines += ['После штатного punc_norm: ' + row['effectiveText'], '']
        for kind in ('gigaam', 'whisper'):
            lines += [kind + ': ' + next(item['recognizedText'] for item in asr[kind] if item['id'] == row['id']), '']
    lines += ['## Повторение и источники', '', 'Плеер: `audio-examples/chatterbox-multilingual-v3/index.html`. '
              'Команды/ограничения в `ml/chatterbox-tts/README.md`.', '',
              '- https://github.com/resemble-ai/chatterbox', '- https://huggingface.co/ResembleAI/chatterbox', '- https://github.com/resemble-ai/Perth']
    REPORT.with_suffix('.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    render(config, rows, asr, cosys, cosy, omnirefs, omni, qwen)
    print(json.dumps({'samples': len(rows), 'asrChecks': 2*len(rows), 'previousFilesVerified': len(preserved['sha256'])}))


def render(config, rows, asr, cosys, cosy, omnirefs, omni, qwen):
    recognized = {kind: {} for kind in ('gigaam', 'whisper')}
    for source in (asr, cosy['asr'], qwen['asr']):
        for kind in recognized:
            recognized[kind].update({row['id']: row['recognizedText'] for row in source[kind]})
    recognized['gigaam'].update({row['id']: row['recognizedText'] for row in omni['asr']['results']})
    recognized['whisper'].update({row['id']: row['recognizedText'] for row in omni['whisperDiagnostics']['results']})
    def card(row, label):
        href = '../' + (ROOT / row['wav']['path']).relative_to(ROOT / 'audio-examples').as_posix()
        out = '<article><h3>' + html.escape(label) + '</h3><audio controls preload="metadata" src="' + html.escape(href) + '"></audio>'
        out += f'<small>Аудио {row["wav"]["durationSeconds"]:.2f}с · синтез {row["synthesisSeconds"]:.2f}с · RTF {row["realTimeFactor"]:.2f}</small>'
        if row in rows and row['effectiveText'] != row['text']:
            out += '<p>Штатная пунктуация: ' + html.escape(row['effectiveText']) + '</p>'
        for kind in recognized:
            if row['id'] in recognized[kind]:
                out += '<details><summary>' + kind + '</summary><p>' + html.escape(recognized[kind][row['id']]) + '</p></details>'
        return out + '</article>'
    sections = []
    titles = {'short': 'Обычная русская реплика', 'hardware': 'RTX и гигабайты', 'numbers': 'Числа и дроби', 'iphone': 'iPhone, GitHub и TypeScript', 'docker': 'Ответ DeepSeek: Docker', 'gaming': 'Ответ DeepSeek: игры', 'short-repeat': 'Повтор короткой фразы'}
    for case in config['cases']:
        cards = ''.join(card(row, 'Chatterbox V3 · официальный CPU FP32 · seed' + str(row['seed'])) for row in rows if row['case']['id'] == case['id'])
        cards += ''.join(card(row, 'CosyVoice3 · Q8 Vulkan · seed' + str(row['parameters']['seed'])) for row in cosys if row['case']['id'] == case['id'])
        cards += ''.join(card(row, 'OmniVoice · Vulkan · ' + str(row['parameters']['steps']) + ' шагов') for row in omnirefs if row['case']['id'] == case['id'])
        cards += ''.join(card(row, 'Qwen1.7B Aiden · Python FP32 · seed' + str(row['seed'])) for row in qwen['results'] if row['case'] == case['id'])
        sections.append('<section id="' + case['id'] + '"><h2>' + titles[case['id']] + '</h2><p>' + html.escape(case['text']) + '</p><div class="grid">' + cards + '</div></section>')
    page = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Chatterbox Multilingual V3: сравнение речи</title><style>body{font:16px/1.5 system-ui;max-width:1180px;margin:32px auto;padding:0 24px;background:#f5f7f9;color:#24313d}section{background:white;padding:24px;border-radius:16px;margin:24px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:24px}audio{width:100%}h3{font-size:17px}small{color:#56616c}.note{background:#fff0ca;padding:14px;border-radius:8px}details{margin-top:12px}</style>'
    page += '<h1>Chatterbox Multilingual V3 · русский CPU</h1><p>Официальные исходные веса, явный русский язык и прежний синтетический русский образец Qwen Aiden. Те же исходные фразы, без внешнего развёртывания чисел.</p><p class="note">Все попытки сохранены. ASR под спойлерами помогает проверить слова, но не подтверждает правильное произношение дробей, акцент или интонацию. Скорость исторических записей измерялась при другом фоне ноутбука.</p><p><a href="../omnivoice-cpu/index.html">OmniVoice и Qwen</a> · <a href="../cosyvoice3-local/index.html">CosyVoice3</a></p>'
    if (ROOT / 'audio-examples/voxcpm2-local/index.html').exists():
        page += '<p><a href="../voxcpm2-local/index.html">Следующий кандидат: VoxCPM2</a></p>'
    page += ''.join(sections) + '<script>document.querySelectorAll("audio").forEach(a=>a.addEventListener("play",()=>document.querySelectorAll("audio").forEach(b=>{if(a!==b)b.pause()})))</script></html>'
    (FOLDER / 'index.html').write_text(page, encoding='utf-8')
    (FOLDER / 'README.md').write_text('Откройте index.html: Chatterbox Multilingual V3 и сохранённые CosyVoice/Omni/Qwen.\nОтчёт docs/research/2026-11-03-chatterbox-multilingual-v3.md.\n', encoding='utf-8')


if __name__ == '__main__':
    main()
