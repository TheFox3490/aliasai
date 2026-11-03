"""Verify WAV provenance and export the listening page and research report."""
import hashlib
import html
import json
from pathlib import Path
import statistics
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/moss-tts-nano-onnx'
REPORT = ROOT / 'docs/research/2026-11-03-moss-tts-nano-onnx-cpu'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def stats(rows):
    distinct = [row for row in rows if row['case']['id'] != 'short-repeat']
    short = next(row for row in rows if row['case']['id'] == 'short')
    repeat = next(row for row in rows if row['case']['id'] == 'short-repeat')
    return {'count': len(rows), 'medianRtfDistinct': statistics.median(row['realTimeFactor'] for row in distinct),
            'rtfRangeDistinct': [min(row['realTimeFactor'] for row in distinct), max(row['realTimeFactor'] for row in distinct)],
            'medianFirstPcmBlockSeconds': statistics.median(row['firstPcmBlockSeconds'] for row in distinct),
            'firstPcmBlockRangeSeconds': [min(row['firstPcmBlockSeconds'] for row in distinct), max(row['firstPcmBlockSeconds'] for row in distinct)],
            'medianLoadSeconds': statistics.median(row['environment']['modelLoadSeconds'] for row in distinct),
            'peakWorkingSetGiB': max(row['memory']['peakWorkingSetBytes'] for row in rows) / 1073741824,
            'coldReadyToWavSeconds': short['readyToWavSeconds'],
            'repeatSameWav': short['wav']['sha256'] == repeat['wav']['sha256']}


def main():
    rows = []
    failures = []
    for path in sorted(FOLDER.glob('*.json')):
        row = load(path)
        if 'parameters' not in row or 'case' not in row:
            continue
        if row['status'] != 'ok':
            failures.append(row)
            continue
        wav = ROOT / row['wav']['path']
        if sha(wav) != row['wav']['sha256']:
            raise ValueError('WAV changed: ' + row['id'])
        with wave.open(str(wav), 'rb') as reader:
            if (reader.getnchannels(), reader.getsampwidth(), reader.getframerate(), reader.getnframes()) != (
                    row['wav']['channels'], 2, 48000, row['wav']['samples']):
                raise ValueError('Unexpected WAV format')
        if row['finishReason'] != 'model_stop' or row['normalStops'] != len(row['framesPerChunk']):
            raise ValueError('Missing complete model stop')
        if any(not 0 < frames < 375 for frames in row['framesPerChunk']):
            raise ValueError('Truncated frame stream')
        if row['group'] != 'cleanup' and row['preparedTexts']['text'] != row['text']:
            raise ValueError('Raw text was normalized')
        rows.append(row)
    profiles = {}
    for row in rows:
        if row['group'] != 'bench':
            continue
        key = f'{row["parameters"]["voice"]}-t{row["parameters"]["threads"]}'
        selected = [item for item in rows if item['group'] == 'bench' and
                    item['parameters']['voice'] == row['parameters']['voice'] and
                    item['parameters']['threads'] == row['parameters']['threads']]
        if len(selected) == 5:
            profiles[key] = stats(selected)
    if len(rows) < 50 or any(key not in profiles for key in ('Ava-t4', 'Ava-t8', 'Ava-t2', 'Ava-t1', 'Adam-t4', 'qwen-reference-t4')):
        raise ValueError('Expected full canonical benchmark/listening matrix')
    asr = load(FOLDER / 'asr-results.json')
    recognized = {item['id']: item['recognizedText'] for item in asr['results']}
    whisper = load(FOLDER / 'whisper-diagnostics.json')
    whisper_text = {item['id']: item['recognizedText'] for item in whisper['results']}
    if len(asr['results']) != 32 or len(whisper['results']) != 10:
        raise ValueError('Expected 32 GigaAM and 10 independent Whisper checks')
    for item in asr['results'] + whisper['results']:
        row = next(row for row in rows if row['id'] == item['id'])
        if row['wav']['sha256'] != item['sha256']:
            raise ValueError('ASR source differs')
    qwen_path = ROOT / 'docs/research/2026-11-02-qwen-tts-performance.json'
    silero_path = ROOT / 'docs/research/2026-11-03-silero-tts-cpu.json'
    qwen, silero = load(qwen_path), load(silero_path)
    for baseline in (qwen, silero):
        for row in baseline['results']:
            if sha(ROOT / row['wav']['path']) != row['wav']['sha256']:
                raise ValueError('Historical WAV changed')
    preservation = load(FOLDER / 'preservation.json')
    for relative, digest in preservation['sha256'].items():
        if sha(ROOT / relative) != digest:
            raise ValueError('Previous asset changed: ' + relative)
    notes = [
        'Sequential resident ONNX CPU runs, default fixed sampled-frame graph. Seed42, no extra quantization, pitch/tempo/volume processing or LLM calls.',
        'All source texts are frozen. WeText is disabled because upstream language routing is English/Chinese only. Raw cases also disable robust cleanup. Actual prepared text and upstream text chunks are retained.',
        'Upstream API imports torch/torchaudio for reference loading; neural TTS and codec execute via ONNX Runtime CPU. This is not a claim of a torch-free Python environment.',
        'First PCM timing is observed when the internal streaming codec returns a nonempty decoded block, after input preparation/prefill. It excludes model loading, playback-device latency and app transport. The synchronous official synthesize API buffers audio; AliasAI still has no connected TTS.',
        'RTF includes internal streaming generation, codec decode, any upstream inter-chunk pauses in audio duration, and WAV saving. Historical Qwen/Silero measurements used different models, voices, formats and runtimes, not a controlled precision-matched speed comparison.',
        'Ava/Adam presets use English reference voices. qwen-reference clones an existing SYNTHETIC Russian Qwen Aiden WAV, not a human. Its first request includes reference encoding, subsequent requests reuse codes.',
        'Single desktop pass per profile. No fixed CPU frequency/temperature or background OS load controls. The initial Ava-t4 short was a separate smoke process; the resumed Docker request also loaded a fresh runtime. Per-request cold flags remain explicit.',
        'A process CPU sample during the benchmark found concurrent Chrome CPU load. User processes were not stopped. Observed thread-profile differences cannot be attributed solely to thread count; background sample is retained in the JSON report.',
        'Model stop confirmed for every text chunk; capped or failed outputs are diagnostic only. Native stereo 48kHz PCM16, no postprocessing. ASR is a word sanity check, not a listening score for timbre, stress, naturalness or English pronunciation.',
    ]
    data = {'date': '2026-11-03', 'modelLock': load(ROOT / 'ml/moss-tts/model-lock.json'),
            'runtimeLockSha256': sha(ROOT / 'ml/moss-tts/uv.lock'),
            'machine': load(ROOT / 'artifacts/moss-machine.json'), 'methodology': notes,
            'backgroundLoadSample': load(ROOT / 'artifacts/moss-background-load.json'),
            'profiles': profiles, 'results': rows, 'failures': failures, 'asr': asr, 'whisperDiagnostics': whisper,
            'preservation': {'verifiedFileCount': len(preservation['sha256']), 'manifestSha256': sha(FOLDER / 'preservation.json')},
            'references': {'qwen': {'path': qwen_path.relative_to(ROOT).as_posix(), 'sha256': sha(qwen_path), 'summary': qwen['summary']},
                           'silero': {'path': silero_path.relative_to(ROOT).as_posix(), 'sha256': sha(silero_path), 'profiles': silero['profiles']}}}
    data['assessment'] = {
        'status': 'Assistant recommendation, not an approved production model choice',
        'speed': 'Ava t1 median RTF 1.122, first internal decoded PCM block median 0.588s. Still slightly slower than playback; no app streaming or audible-device latency measured.',
        'content': 'Ordinary Russian compass/thermopaste phrases were mostly recovered by GigaAM. Raw numbers, times/prices, RTX model IDs and some Latin names produced poor transcripts. Independent Whisper checks on 10 suspicious files also show substantial losses/changes; neither ASR alone is a listening score.',
        'reference': 'The synthetic Russian Qwen reference did not remove these raw-input problems in the tested examples. This does not establish quality with other human reference voices or checkpoints.',
        'recommendation': 'Listen before any integration. This tested configuration does not demonstrate reliable arbitrary raw-text narration without a pronunciation/number frontend. OmniVoice remains a proposed next experiment; it is not installed here.',
    }
    REPORT.with_suffix('.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# MOSS-TTS-Nano: ONNX CPU на i7-1355U', '',
             'Дата: 3 ноября 2026. Отдельный эксперимент; TTS приложения и вкладка «Синтез» не менялись.', '',
             '## Профили', '', '| Голос / потоки | Медиана RTF | Первый PCM-блок, медиана | Пик host RAM | Повтор WAV |',
             '|---|---:|---:|---:|---|']
    for name, item in profiles.items():
        lines.append(f'| {name} | {item["medianRtfDistinct"]:.3f} | {item["medianFirstPcmBlockSeconds"]:.3f} с | {item["peakWorkingSetGiB"]:.2f} ГиБ | {item["repeatSameWav"]} |')
    lines += ['', 'RTF < 1 означает генерацию быстрее длительности WAV. Быстрый первый блок не гарантирует непрерывное воспроизведение.', '',
              '## Наблюдения', '',
              'На четырёх исходных текстах Ava/1 поток: медиана RTF 1.122, первый внутренний PCM-блок 0.588 с, пик host working set 1.75 ГиБ. Генерация всё ещё немного медленнее воспроизведения. Холодный запуск до полного короткого WAV — 26.36 с; в диалоговом приложении модель следует держать загруженной.',
              'Обычные русские реплики про компас и термопасту GigaAM восстанавливает в основном связно. На числах, времени/цене, RTX и части латинских названий получены серьёзные потери и замены. Десять подозрительных WAV перепроверены Whisper без подсказок: проблемы не ограничиваются одной GigaAM. Например, RTX-пробы у обеих ASR не сохраняют исходное содержание, дата/цена 1500 рублей тоже распознаются неверно.',
              'Русский синтетический образец Qwen проблему на этих тестах не устранил. Человеческое прослушивание агент не проводил; естественность, ударения и точное английское произношение следует оценить в плеере. Вывод ограничен этими весами/голосами/настройками, не всей архитектурой и не всеми возможными референсами.',
              'Рекомендация ассистента: пока не выбирать эту конфигурацию для интеграции как надёжное чтение произвольного исходного текста. Следующий предложенный кандидат — OmniVoice; он в этом этапе не устанавливался.', '',
              '## Методика и ограничения', ''] + ['- ' + note for note in notes]
    lines += ['', '## Тексты и прослушивание', '',
              f'Успешных вызовов: {len(rows)}. Диагностических неудач: {len(failures)}. GigaAM-проверок полных WAV: {len(asr["results"])}; независимых Whisper-проверок подозрительных примеров: {len(whisper["results"])}.',
              'Плеер: `audio-examples/moss-tts-nano-onnx/index.html`. Исходные ответы DeepSeek Docker/gaming и контроль компаса совпадают с Qwen/Silero; iPhone/GitHub/TypeScript — подготовленный тест.',
              'Дополнительно: прежние русские ответы DeepSeek, омографы, даты/время/числа, RTX и Kubernetes, три варианта пунктуации.',
              'Развёрнутые исходные данные, исходные/эффективные тексты, SHA WAV, блоки потока и расшифровки — в соседнем JSON.', '',
              '## Повторение', '', '```powershell',
              'uv sync --project ml/moss-tts --frozen --python 3.12 --link-mode copy',
              '.\\ml\\moss-tts\\.venv\\Scripts\\python.exe ml/moss-tts/prepare.py',
              '.\\ml\\moss-tts\\run.ps1 -Mode All',
              '.\\.venv\\Scripts\\python.exe ml/moss-tts/check_audio.py',
              '.\\.venv\\Scripts\\python.exe ml/moss-tts/diagnose_whisper.py',
              '.\\ml\\moss-tts\\.venv\\Scripts\\python.exe ml/moss-tts/preservation.py --verify',
              '.\\ml\\moss-tts\\.venv\\Scripts\\python.exe ml/moss-tts/summarize.py', '```', '',
              'Source clone must be at the pinned revision in model-lock.json. Existing WAVs are verified and never overwritten.', '',
              '## Источники', '',
              '- https://github.com/OpenMOSS/MOSS-TTS-Nano',
              '- https://huggingface.co/OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX',
              '- https://huggingface.co/OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX']
    REPORT.with_suffix('.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')

    def player(row, label, kind='moss'):
        href = '../' + (ROOT / row['wav']['path']).relative_to(ROOT / 'audio-examples').as_posix()
        if kind == 'moss':
            seconds, duration, rtf = row['synthesisAndSaveSeconds'], row['wav']['durationSeconds'], row['realTimeFactor']
            extra = f' · первый PCM {row["firstPcmBlockSeconds"]:.2f} с'
            transcript = recognized.get(row['id'])
        elif kind == 'qwen':
            seconds, duration, rtf = row['synthesisSeconds'], row['durationSeconds'], row['realTimeFactor']
            extra, transcript = '', None
        else:
            seconds, duration, rtf = row['synthesisSeconds'], row['wav']['durationSeconds'], row['realTimeFactor']
            extra, transcript = '', None
        details = ''
        if kind == 'moss' and row['id'] in recognized:
            details += '<details><summary>Расшифровка GigaAM</summary><p>' + html.escape(transcript or 'Пустая расшифровка') + '</p></details>'
        if kind == 'moss' and row['id'] in whisper_text:
            details += '<details><summary>Перепроверка Whisper</summary><p>' + html.escape(whisper_text[row['id']] or 'Пустая расшифровка') + '</p></details>'
        return f'<article><h3>{html.escape(label)}</h3><audio controls preload="metadata" src="{html.escape(href)}"></audio><small>Аудио {duration:.2f} с · генерация {seconds:.2f} с · RTF {rtf:.3f}{extra}</small>' + details + '</article>'

    def get(voice, case, group='bench', threads=4):
        return next(row for row in rows if row['group'] == group and row['parameters']['voice'] == voice and
                    row['parameters']['threads'] == threads and row['case']['id'] == case)
    sections = []
    titles = {'short': 'Короткая контрольная реплика', 'docker': 'Docker и контейнеризация',
              'gaming': 'Игры и английские названия', 'iphone': 'iPhone, GitHub и TypeScript',
              'compass-full': 'Связная игровая реплика', 'thermopaste': 'Термопаста',
              'homographs': 'Омографы и ударения', 'numbers': 'Числа', 'date-time': 'Дата и время',
              'hardware': 'Сокращения и номера моделей', 'unfamiliar': 'Технические термины',
              'statement': 'Интонация: утверждение', 'question': 'Интонация: вопрос',
              'exclamation': 'Интонация: восклицание'}
    for case in ('short', 'docker', 'gaming', 'iphone'):
        source = get('Ava', case)
        cards = [player(get(voice, case), 'MOSS · ' + ('русский синтетический образец Qwen' if voice == 'qwen-reference' else voice))
                 for voice in ('Ava', 'Adam', 'qwen-reference')]
        q = next(row for row in qwen['results'] if row['engine'] == 'vulkan-all' and row['case'] == case)
        s = next(row for row in silero['results'] if row['group'] == 'bench' and row['speaker'] == 'eugene' and
                 row['sampleRate'] == 24000 and row['threads'] == 4 and row['case']['id'] == case)
        cards += [player(q, 'Qwen · Aiden · прежняя запись Vulkan', 'qwen'), player(s, 'Silero · Eugene · прежняя запись', 'silero')]
        sections.append('<section><h2>' + html.escape(titles[case]) + '</h2><p>' + html.escape(source['text']) + '</p>' +
                        ('<p class="note">В этой исходной записи Silero латинские названия пропускает. Ручные замены здесь не применены.</p>' if case != 'short' else '') +
                        '<div class="grid">' + ''.join(cards) + '</div></section>')
    for case in [row['case']['id'] for row in rows if row['group'] == 'listening' and row['parameters']['voice'] == 'Ava']:
        row = get('Ava', case, 'listening')
        sections.append('<section><h2>' + html.escape(titles[case]) + '</h2><p>' + html.escape(row['text']) + '</p><div class="grid">' +
                        ''.join(player(get(voice, case, 'listening'), 'MOSS · ' + ('русский синтетический образец Qwen' if voice == 'qwen-reference' else voice)) for voice in ('Ava', 'qwen-reference')) + '</div></section>')
    profile_table = '<table><tr><th>Голос / потоки</th><th>RTF</th><th>Первый PCM</th></tr>' + ''.join(
        f'<tr><td>{html.escape(name)}</td><td>{item["medianRtfDistinct"]:.3f}</td><td>{item["medianFirstPcmBlockSeconds"]:.3f} с</td></tr>'
        for name, item in profiles.items()) + '</table>'
    page = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MOSS-TTS-Nano: примеры и сравнение</title>' + \
        '<style>body{font:16px/1.5 system-ui;max-width:1180px;margin:32px auto;padding:0 24px;background:#f5f7f9;color:#24313d}section{background:white;padding:24px;border-radius:16px;margin:24px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:24px}audio{width:100%}h3{font-size:17px}small{color:#56616c}.note{background:#fff0ca;padding:14px;border-radius:8px}details{margin-top:12px}td,th{text-align:left;padding:6px 18px 6px 0}</style>' + \
        '<h1>MOSS-TTS-Nano · ONNX CPU</h1><p>Исходные ответы без словарных замен и LLM-подготовки. Звук 48 кГц, стерео; без изменения высоты, темпа или громкости.</p>' + \
        '<p class="note">На числах, времени, цене и RTX обе независимые ASR дали серьёзные искажения. Это повод внимательно прослушать эти примеры. Успешное завершение генерации не означает точного чтения текста.</p>' + \
        '<p class="note">Ava и Adam — встроенные голоса с английскими образцами. Третий вариант использует прежнюю синтетическую русскую запись Qwen Aiden как образец, это не запись человека. ASR помогает проверить слова, но не оценивает естественность и произношение.</p>' + \
        '<p>Первый PCM — готовность блока внутри движка, без загрузки модели и вывода на динамики. Озвучка приложения пока не подключена. Сравнение Qwen/Silero использует прежние файлы и измерения.</p>' + profile_table + ''.join(sections) + \
        '<details><summary>Все измеренные MOSS WAV</summary>' + ''.join('<p><a href="' + html.escape(Path(row['wav']['path']).name) + '">' + html.escape(row['id']) + '</a></p>' for row in rows) + '</details>' + \
        '<script>document.querySelectorAll("audio").forEach(a=>a.addEventListener("play",()=>document.querySelectorAll("audio").forEach(b=>{if(a!==b)b.pause()})))</script></html>'
    (FOLDER / 'index.html').write_text(page, encoding='utf-8')
    (FOLDER / 'README.md').write_text('Откройте index.html: исходные тексты, три голоса, сравнение с сохранёнными Qwen/Silero и дополнительные тесты.\nПолный отчёт: docs/research/2026-11-03-moss-tts-nano-onnx-cpu.md.\n', encoding='utf-8')
    print(json.dumps({'success': len(rows), 'failures': len(failures), 'profiles': profiles}, indent=2))


if __name__ == '__main__':
    main()
