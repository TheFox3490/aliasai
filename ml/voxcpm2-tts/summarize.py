"""Validate VoxCPM2 measurements and make a listening page with historical controls."""
import hashlib
import html
import json
from pathlib import Path
import wave

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
FOLDER = ROOT / 'audio-examples/voxcpm2-local'
REPORT = ROOT / 'docs/research/2026-11-03-voxcpm2-local'

def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def check(row, rate=None):
    path = ROOT / row['wav']['path']
    assert sha(path) == row['wav']['sha256']
    with wave.open(str(path), 'rb') as wav:
        assert wav.getnchannels() == 1 and wav.getsampwidth() == 2
        assert wav.getframerate() in (24000, 48000)
        if rate:
            assert wav.getframerate() == rate
        assert abs(wav.getnframes() / wav.getframerate() - row['wav']['durationSeconds']) < .001

def main():
    config = load(HERE / 'cases.json')
    rows = [load(p) for p in sorted(FOLDER.glob('*-s4[23]-[a-z]*.json'))]
    assert len(rows) == 13, f'Expected nine offline native, three official CPU and one streaming control: {len(rows)}'
    asr = load(FOLDER / 'asr-results.json')
    for kind in ('gigaam', 'whisper'):
        assert {r['id'] for r in asr[kind]} == {r['id'] for r in rows}
    for row in rows:
        assert row['valid']
        check(row, 48000)
        assert row['text'] == row['case']['text'] == next(c['text'] for c in config['cases'] if c['id'] == row['case']['id'])
        assert sha(FOLDER / (row['id'] + '.txt')) == hashlib.sha256(row['text'].encode('utf-8')).hexdigest()
        assert row['modelLockSha256'] == sha(HERE / 'model-lock.json')
        if row['engine'].startswith('official'):
            assert row['sourceLockSha256'] == sha(HERE / 'source-lock.json')
            assert row['runtimeLockSha256'] == sha(HERE / 'uv.lock')
            assert row['cpuViewLockSha256'] == sha(HERE / 'cpu-view-lock.json')
            assert row['generation']['attempts'][-1]['finishReason'] == 'stop_classifier'
        else:
            assert row['conversionLockSha256'] == sha(HERE / 'conversion-lock.json')
            assert row['nativeLockSha256'] == sha(ROOT / 'ml/omnivoice-tts/native-lock.json')
        for kind in ('gigaam', 'whisper'):
            assert next(item for item in asr[kind] if item['id'] == row['id'])['sha256'] == row['wav']['sha256']
    model = load(HERE / 'model-lock.json')
    for name, item in model['files'].items():
        assert sha(ROOT / model['directory'] / name) == item['sha256']
    conversion = load(HERE / 'conversion-lock.json')
    for name, item in conversion['files'].items():
        assert sha(ROOT / conversion['directory'] / name) == item['sha256']
    source = load(HERE / 'source-lock.json')
    for name, digest in source['files'].items():
        assert sha(ROOT / source['directory'] / name) == digest
    view = load(HERE / 'cpu-view-lock.json')
    assert sha(ROOT / view['directory'] / 'config.json') == view['configSha256']
    for name, digest in view['files'].items():
        assert sha(ROOT / view['directory'] / name) == digest
    preserved = load(FOLDER / 'preservation.json')
    for name, digest in preserved['sha256'].items():
        assert sha(ROOT / name) == digest, name
    method = [
        'Официальные openbmb/VoxCPM2, закреплённые исходники и веса. Native audio.cpp v0.9.3 Vulkan0/8threads: LM f16, AudioVAE native dtype, без GGUF/Q8. Аудиодекодер pth→safetensors: каждый тензор проверен torch.equal с сохранением имён/shape/dtype.',
        'Семь записей C++ seed42, включая повтор, и две дополнительные RTX/числа seed43. Официальный Python CPU FP32/8threads/interop1 — короткая фраза, RTX и числа seed42; отдельное минимальное inference-окружение, исходники не изменены, optimize/compile/denoiser выключены. Upstream сохраняет BF16 на CPU: FP32 задан явно в отдельном config view, остальные файлы — только читаемые побитово одинаковые hardlinks; cpu-view-lock закрепляет override.',
        'Сырые тексты совпадают с предыдущими тестами. normalize=False, внешней подготовки чисел/транслитерации/LLM нет. CFG2/10steps/min2/max4096, offline badcase retry штатные три попытки; 4096 — заданный стендом потолок, upstream также ограничивает длину по text/audio ratio.',
        'Прежний СИНТЕТИЧЕСКИЙ русский Qwen Aiden 4.08с как isolated speaker reference, без prompt transcript. Компас совпадает с reference и служит контролем клонирования; остальные пять текстов отличаются. Записей людей нет.',
        'Резидентное время native включает кодирование reference (кэш в рамках сессии), LM/DiT/AudioVAE; загрузка и запись WAV отдельно в batch execution. CPU public generate заново готовит reference каждый раз; сравнение скорости/семплов не доказывает численный паритет native/Python. Разные RNG и точность могут менять произношение.',
        'Python stop-head hook только наблюдает классификатор остановки; финальный stop=1 проверен до приёма WAV. Немодифицированный native CLI не публикует stop reason/число patches: завершение CLI и WAV проверены, EOS/естественная остановка native не утверждается.',
        'Streaming — отдельный RTX seed42, retry=False, grow1→2→4 patches, left context3. 20мс опрос полных chunk WAV от старта процесса: первая пригодная порция ВКЛЮЧАЕТ загрузку модели и запись файла. Это не warm TTFA и не первый слышимый звук; session.wall_ms отдельно из native.',
        'Только после TTS: полный WAV, без текстовых подсказок, GigaAM CTC INT8 и независимый Whisper small INT8 beam5. ASR не проверяет акцент, тембр, естественность или правильное склонение дроби — это оценивает пользователь.',
        'Исторические скорости при другом фоне/температуре/частотах ноутбука, описательное сравнение. Нет интеграции в приложение, платных запросов или чтения remote-api.txt. Все попытки/логи сохранены.'
    ]
    short = next(r for r in rows if r['id'] == 'f16-vulkan-main-n10-s42-short')
    repeat = next(r for r in rows if r['id'] == 'f16-vulkan-main-n10-s42-short-repeat')
    data = {'date': '2026-11-03', 'model': 'VoxCPM2', 'modelLock': model, 'conversionLock': conversion,
            'sourceRevision': source['revision'], 'config': config, 'results': rows, 'asr': asr,
            'officialLifecycle': load(FOLDER / 'official-lifecycle.json'), 'systemEnvironment': load(FOLDER / 'system-environment.json'), 'methodology': method,
            'previousFilesVerified': len(preserved['sha256']),
            'repeatControl': {'sameWavSha256': short['wav']['sha256'] == repeat['wav']['sha256'],
                              'note': 'Same seed/reference/text; independent native sessions, different cache/load/background state. Compass also matches reference transcript.'},
            'setupFailure': load(FOLDER / 'setup-failure.json'),
            'assessment': 'Agent inspected measurements and ASR, not human listening. User rejected VoxCPM2 after listening: number pronunciation turns into gibberish. OmniVoice remains their prior quality reference.'}
    findings = [
        'Native Vulkan: девять offline WAV,22.61–70.66с на3.52–12.16с речи,RTF5.68–7.51. Python CPU FP32:74.34/83.45/128.12с на3.84/7.04/10.88с,RTF19.36/11.85/11.78. Imports6.34с/model load19.08с отдельно. Это описательные измерения с разной длиной выходов и подготовкой reference, не контролируемая оценка ускорения.',
        'RTX нестабилен: native seed42 Whisper30910/40910 и искажённые числительные GigaAM; seed43 Whisper3070/4070, но GigaAM также искажает числительные. Python Whisper37D/47E Tennis и неразборчивые числовые фрагменты GigaAM. Один удачный нормализованный Whisper transcript не доказывает правильного произношения.',
        '2026/12/25 в обеих реализациях в основном восстанавливаются. Дробь ненадёжна: native42 «три четырнадцать»/3-14, native43 «три четркасекунды»/3,13; Python «три тысячи четырнадцать»/3014. Поэтому проблема не ограничивается одним C++-переносом. Это ASR-диагностика, не человеческое прослушивание или утверждение о потолке модели с любыми настройками/нормализатором.',
        'Компас и повтор распознаются правильно; native WAV побитово совпадают. iPhone/GitHub/TypeScript и игровые названия восстанавливаются в Whisper, GigaAM показывает фонетические отличия. Docker: GigaAM «докер», Whisper «доктор» — пример расхождения ASR, который надо оценить на слух.',
        'Streaming RTX:46.20с на7.36с аудио,13полных порций; первый chunk WAV через23.72с от запуска с загрузкой модели. Конкатенация всех chunk PCM побитово равна итоговому WAV. При RTF6.28 сама потоковая выдача не обеспечивает непрерывную речь в реальном времени; warm TTFA не измерен.'
    ]
    data['findings'] = findings
    REPORT.with_suffix('.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# VoxCPM2: локальный русский синтез', '', 'Дата: 3 ноября 2026. Intel i7-1355U / Iris Xe / 32GiB / Windows. '
             'Плеер: audio-examples/voxcpm2-local/index.html.', '', 'Пользователь после прослушивания отверг VoxCPM2: числительные превращаются в кашу. OmniVoice остаётся его прежним ориентиром качества.', '', '## Измерения', '',
             '| Проба | Синтез, с | Аудио, с | RTF |', '|---|---:|---:|---:|']
    for row in rows:
        lines.append(f'| {row["id"]} | {row["synthesisSeconds"]:.2f} | {row["wav"]["durationSeconds"]:.2f} | {row["realTimeFactor"]:.2f} |')
    stream = next(r for r in rows if r['parameters'].get('streaming'))
    lines += ['', '## Наблюдения', ''] + ['- ' + f for f in findings]
    lines += ['', f'Первый полный chunk WAV: {stream["firstCompleteChunkFileSecondsIncludingLoad"]:.2f}с от запуска процесса; '
              f'весь процесс {stream["processWallSecondsIncludingLoad"]:.2f}с. Загрузка включена, тёплый TTFA не измерен.', '',
              f'CPU: импорты {data["officialLifecycle"]["timings"]["importsSeconds"]:.2f}с, загрузка модели {data["officialLifecycle"]["timings"]["modelLoadSeconds"]:.2f}с. FP32/8threads/interop1, compile выключен; отдельный dtype config закреплён в cpu-view-lock.json. Полные окружение и hashes — в JSON-отчёте.', '',
              '## Методика и границы', ''] + ['- ' + text for text in method]
    lines += ['', 'Первый официальный запуск остановился до генерации: стенд ошибочно ожидал автоматический CPU→FP32, upstream оставил BF16. Это ошибка проверки стенда, не сбой аудиогенерации модели. Сохранён initial-run-failed.log; повтор с явным FP32 выполнен отдельно.', '', f'Сохранность {len(preserved["sha256"])} прежних файлов проверена. Новых WAV:13; ASR-проверок:26.', '', '## Расшифровки', '']
    for row in rows:
        lines += ['### ' + row['id'], '', row['text'], '']
        for kind in ('gigaam', 'whisper'):
            lines += [kind + ': ' + next(i['recognizedText'] for i in asr[kind] if i['id'] == row['id']), '']
    lines += ['## Источники', '', '- https://github.com/OpenBMB/VoxCPM/tree/' + source['revision'],
              '- https://huggingface.co/openbmb/VoxCPM2/tree/' + model['revision'],
              '- https://github.com/0xShug0/audio.cpp/tree/v0.9.3']
    REPORT.with_suffix('.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    render(config, rows, asr)
    print(json.dumps({'samples': len(rows), 'asrChecks': 2*len(rows), 'preserved': len(preserved['sha256'])}))

def render(config, rows, asr):
    omni = load(ROOT / 'docs/research/2026-11-03-omnivoice-local-tts.json')
    qwen = load(ROOT / 'docs/research/2026-11-03-qwen-tts-1.7b.json')
    controls = [r for r in omni['results'] if r['id'] in {'native-f16-fa-bench-n32-short', 'native-f16-fa-bench-n32-iphone', 'native-f16-fa-listening-n32-hardware', 'native-f16-fa-listening-n8-hardware', 'native-f16-fa-listening-n8-numbers'}]
    recognized = {kind: {r['id']: r['recognizedText'] for r in asr[kind]} for kind in ('gigaam', 'whisper')}
    for kind in recognized:
        recognized[kind].update({r['id']: r['recognizedText'] for r in qwen['asr'][kind]})
    recognized['gigaam'].update({r['id']: r['recognizedText'] for r in omni['asr']['results']})
    recognized['whisper'].update({r['id']: r['recognizedText'] for r in omni['whisperDiagnostics']['results']})
    def card(row, label):
        check(row)
        href = '../' + (ROOT / row['wav']['path']).relative_to(ROOT / 'audio-examples').as_posix()
        output = '<article><h3>' + html.escape(label) + '</h3><audio controls preload="metadata" src="' + html.escape(href) + '"></audio>'
        output += f'<small>Аудио {row["wav"]["durationSeconds"]:.2f}с · синтез {row["synthesisSeconds"]:.2f}с · RTF {row["realTimeFactor"]:.2f}</small>'
        if row.get('firstCompleteChunkFileSecondsIncludingLoad'):
            output += f'<p>Первая порция: {row["firstCompleteChunkFileSecondsIncludingLoad"]:.2f}с с загрузкой модели.</p>'
        for kind in recognized:
            if row['id'] in recognized[kind]:
                output += '<details><summary>' + kind + '</summary><p>' + html.escape(recognized[kind][row['id']]) + '</p></details>'
        return output + '</article>'
    sections = []
    titles = {'short': 'Русская реплика', 'hardware': 'RTX и гигабайты', 'numbers': 'Числа и дробь', 'iphone': 'iPhone, GitHub, TypeScript', 'docker': 'Ответ DeepSeek: Docker', 'gaming': 'Ответ DeepSeek: игры', 'short-repeat': 'Повтор короткой фразы'}
    for case in config['cases']:
        cards = ''
        for row in rows:
            if row['case']['id'] == case['id']:
                label = 'VoxCPM2 · официальный Python CPU FP32' if row['engine'].startswith('official') else 'VoxCPM2 · C++ Vulkan F16'
                if row['parameters'].get('streaming'):
                    label += ' · потоковая проба'
                cards += card(row, label + ' · seed' + str(row.get('seed', row['parameters'].get('seed', 42))))
        for row in controls:
            if row['case']['id'] == case['id']:
                cards += card(row, 'OmniVoice · Vulkan · ' + str(row['parameters']['steps']) + ' шагов')
        for row in qwen['results']:
            if row['case'] == case['id']:
                cards += card(row, 'Qwen1.7B · CPU · seed' + str(row['seed']))
        sections.append('<section id="' + case['id'] + '"><h2>' + titles[case['id']] + '</h2><p>' + html.escape(case['text']) + '</p><div class="grid">' + cards + '</div></section>')
    page = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>VoxCPM2: прослушивание</title><style>body{font:16px/1.5 system-ui;max-width:1180px;margin:32px auto;padding:0 24px;background:#f5f7f9;color:#24313d}section{background:white;padding:24px;border-radius:16px;margin:24px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:24px}audio{width:100%}h3{font-size:17px}small{color:#56616c}.note{background:#fff0ca;padding:14px;border-radius:8px}details{margin-top:12px}</style>'
    page += '<h1>VoxCPM2 · русский синтез</h1><p>Официальные веса: C++ Vulkan F16 и три контрольные записи официального Python CPU FP32. Тот же синтетический русский образец Qwen Aiden.</p><p class="note">Исходные тексты, числа не развёрнуты. Все попытки сохранены. ASR под спойлерами не оценивает акцент, интонацию и склонение дроби. Историческая скорость Omni/Qwen измерялась при другом фоне ноутбука. Первая потоковая порция измерена вместе с загрузкой, это не тёплый TTFA.</p><p><a href="../omnivoice-cpu/index.html">OmniVoice и Qwen</a> · <a href="../cosyvoice3-local/index.html">CosyVoice3</a> · <a href="../chatterbox-multilingual-v3/index.html">Chatterbox V3</a></p>'
    page += ''.join(sections) + '<script>document.querySelectorAll("audio").forEach(a=>a.addEventListener("play",()=>document.querySelectorAll("audio").forEach(b=>{if(a!==b)b.pause()})))</script></html>'
    (FOLDER / 'index.html').write_text(page, encoding='utf-8')
    (FOLDER / 'README.md').write_text('Откройте index.html — VoxCPM2, OmniVoice и Qwen.\nОтчёт: docs/research/2026-11-03-voxcpm2-local.md.\n', encoding='utf-8')

if __name__ == '__main__':
    main()
