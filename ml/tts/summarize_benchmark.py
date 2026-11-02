"""Validate and export all fixed TTS performance/listening cases."""
from pathlib import Path
import hashlib
import html
import json
import statistics
import platform
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-benchmark-20261102'
REPORT = ROOT / 'docs/research/2026-11-02-qwen-tts-performance'
ENGINES = ('python','native-cpu','vulkan-talker','vulkan-all')
LABELS = {'python':'Python CPU FP32','native-cpu':'C++ CPU (GGML release)','vulkan-talker':'C++ Vulkan: основная модель','vulkan-all':'C++ Vulkan: модель и аудиочасть'}
CASE_LABELS = {'short':'Короткая реплика','docker':'Docker','gaming':'Valve · Half-Life · Steam Deck','iphone':'iPhone · GitHub · TypeScript','short-repeat':'Повтор короткой реплики'}


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def main():
    config = load(ROOT / 'ml/tts/benchmark-cases.json')
    asr = load(FOLDER / 'asr-results.json')
    assert len(asr['results']) == 16, 'Expected four distinct texts for each of four modes'
    data = {'date':'2026-11-02','model':'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice','config':config,
        'configSha256':sha(ROOT/'ml/tts/benchmark-cases.json'),'machine':load(ROOT/'artifacts/tts-benchmark-machine.json') if (ROOT/'artifacts/tts-benchmark-machine.json').exists() else {'platform':platform.platform(),'note':'Detailed machine capture not supplied'},
        'methodology':'One sequential pass, four distinct texts plus same-seed short repeat. Python resident worker, native new process per call. No simultaneous agent builds/inferences; no OS/shader cache flush; balanced power; ordinary desktop environment, not thermally controlled. Primary comparison is synthesis+decode RTF; full wall latency includes differing startup/reuse. Python FP32 vs native Q8 transformer/F32 conditioning/F16-F32 decoder: practical configuration comparison, not precision-matched engine isolation. Native verbosity5; Python normal worker diagnostics. No streaming TTFA.',
        'results':[],'summary':{},'asr':asr,'runtime':load(ROOT/'.runtime/llama-qwen-tts-corrected-release-ggml/build-result.json'),
        'nativeModels':load(ROOT/'ml/tts/voice-parity-model-lock.json')}
    data['preservation']=load(FOLDER/'preservation.json') if (FOLDER/'preservation.json').exists() else {'verifiedFileCount':0,'note':'Historical artifact verification not supplied for this rerun'}
    data['asrDiagnostics']=load(FOLDER/'asr-diagnostics.json')
    data['asrDiagnostics']['windowResampling']='Independent six-second windows; linear interpolation from 24kHz to16kHz, not a phonetic quality score. Full-file beam5 uses the standard PyAV decoder.'
    data['gigaamDiagnostics']=load(FOLDER/'gigaam-diagnostics.json')
    for engine in ENGINES:
        for case in config['cases']:
            identifier = ('python-' if engine == 'python' else 'run-'+engine+'-') + case['id']
            source = FOLDER / (identifier+'.json')
            result = load(source)
            assert result['valid'] and result['case']['text'] == case['text']
            assert result['seed'] == config['seed'] and result['textUtf8Sha256'] == hashlib.sha256(case['text'].encode()).hexdigest()
            wav = ROOT / result['wav']['path']
            assert sha(wav) == result['wav']['sha256']
            with wave.open(str(wav),'rb') as stream:
                assert (stream.getnchannels(),stream.getsampwidth(),stream.getframerate()) == (1,2,24000)
                duration = stream.getnframes()/24000
            assert abs(duration-result['wav']['durationSeconds']) < 1e-6
            if engine == 'python':
                synth = result['timing']['synthesisMs']/1000
                peak = result['environment']['memoryMiB']['peakWorkingSet']*1048576
                extra = {'coldModel':result['coldModel'],'readySeconds':result['timing']['readyMs']/1000,'modelLoadSeconds':result['timing']['modelLoadMs']/1000,'environment':result['environment']}
            else:
                synth = result['timing']['synthesisSeconds']; peak = result['peakWorkingSetBytes']
                logs = (FOLDER/(identifier+'.log')).read_text(encoding='utf-8')
                assert result['eos'] and result['speaker']
                if engine == 'native-cpu':
                    assert 'CLIP using CPU backend' in logs
                    assert 'offloaded 29/29' not in logs
                else:
                    assert 'offloaded 29/29' in logs
                    assert ('CLIP using CPU backend' if engine == 'vulkan-talker' else 'CLIP using Vulkan0 backend') in logs
                extra = {'timing':result['timing'],'command':result['command'],'gpuEvidence':result['gpuEvidence'],'logSha256':result['logSha256']}
            row = {'id':identifier,'engine':engine,'case':case['id'],'text':case['text'],'durationSeconds':duration,
                'synthesisSeconds':synth,'wallSeconds':result['wallSeconds'],'realTimeFactor':synth/duration,
                'peakHostWorkingSetBytes':peak,'wav':result['wav'],'rawResultSha256':sha(source),**extra}
            data['results'].append(row)
        distinct = [row for row in data['results'] if row['engine']==engine and row['case']!='short-repeat']
        first = next(row for row in distinct if row['case']=='short')
        repeat = next(row for row in data['results'] if row['engine']==engine and row['case']=='short-repeat')
        data['summary'][engine] = {'medianRtf':statistics.median(row['realTimeFactor'] for row in distinct),
            'minRtf':min(row['realTimeFactor'] for row in distinct),'maxRtf':max(row['realTimeFactor'] for row in distinct),
            'totalSynthesisSeconds':sum(row['synthesisSeconds'] for row in distinct),'totalAudioSeconds':sum(row['durationSeconds'] for row in distinct),
            'peakHostWorkingSetGiB':max(row['peakHostWorkingSetBytes'] for row in data['results'] if row['engine']==engine)/1073741824,
            'shortRepeatSameWav':first['wav']['sha256']==repeat['wav']['sha256'],
            'shortInitialSeconds':first['synthesisSeconds'],'shortRepeatSeconds':repeat['synthesisSeconds']}
    # Frozen archived DeepSeek responses; do not issue new paid requests.
    deepseek = load(ROOT/'docs/research/2026-11-02-deepseek-comparison.json')
    for case in config['cases']:
        if case.get('scenario'):
            reply = next(item['reply'] for item in deepseek['remote']['results'] if item['scenario']==case['scenario'] and item['index']==case['index'])
            assert reply == case['text']
    data['sourceDeepSeekSha256']=sha(ROOT/'docs/research/2026-11-02-deepseek-comparison.json')
    data['diagnostics'] = [load(path) for path in sorted(FOLDER.glob('probe-*.json'))]
    data['diagnostics'].append(load(FOLDER/'native-cpu-short.json'))
    REPORT.with_suffix('.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    lines = ['# Qwen3-TTS 0.6B: исправленные CPU/Vulkan и Python','',
        f"В этой серии самый быстрый режим — Vulkan для модели и аудиочасти: медиана RTF {data['summary']['vulkan-all']['medianRtf']:.2f}, примерно в {data['summary']['python']['medianRtf']/data['summary']['vulkan-all']['medianRtf']:.2f} раза быстрее Python FP32 и в {data['summary']['native-cpu']['medianRtf']/data['summary']['vulkan-all']['medianRtf']:.2f} раза быстрее native CPU по медианам четырёх текстов. Генерация всё ещё медленнее воспроизведения.",'',
        'Все 20 генераций завершились полным codec EOS, WAV/SHA/голос проверены. Четыре разных текста и повтор короткого; один последовательный проход. Скорость ниже — это synthesis+decode, без запуска/загрузки. RTF — секунды вычислений на секунду речи, меньше1 быстрее воспроизведения.','',
        '| Режим | Медиана RTF по 4 текстам | Диапазон RTF | Пик host working set, ГиБ |','|---|---:|---:|---:|']
    for engine in ENGINES:
        summary = data['summary'][engine]
        lines.append(f"| {LABELS[engine]} | {summary['medianRtf']:.2f} | {summary['minRtf']:.2f}–{summary['maxRtf']:.2f} | {summary['peakHostWorkingSetGiB']:.2f} |")
    lines += ['', '## Отдельные случаи','', '| Текст | Режим | Аудио, с | Синтез, с | Полное ожидание, с | RTF |','|---|---|---:|---:|---:|---:|']
    for row in data['results']:
        lines.append(f"| {row['case']} | {LABELS[row['engine']]} | {row['durationSeconds']:.2f} | {row['synthesisSeconds']:.2f} | {row['wallSeconds']:.2f} | {row['realTimeFactor']:.2f} |")
    lines += ['', '## Что именно сравнивалось','',
        '- Python: исходная HF модель, CPU FP32/SDPA/8потоков, резидентный worker. Первый запрос включает импорты/SHA/загрузку; остальные модель не перезагружают.',
        '- C++: исправленный b12032, Q8_0 transformer + FP32 embedding table, FP32 fold, прежний F16/F32 mmproj. Все native режимы используют один EXE/модели/набор GGML release DLL. CPU — оптимизированный alderlake backend,8потоков; Vulkan — Intel Iris Xe.',
        '- Это сравнение практических конфигураций, а не выделение чистого эффекта runtime при одинаковой точности весов.',
        '- Native запускается новым процессом на каждую реплику. nonSynthesisSeconds включает загрузку/инициализацию/прочий overhead; это не точный отдельный modelLoad. Резидентный native API здесь ещё не сделан.',
        '- generationSeconds в native уже включает оконное декодирование. finalVocoderSeconds — только остаток после EOS. Для сравнения используется сумма prompt+generation+finalVocoder.',
        '- Seed42, Aiden, Russian, T0.9/topK50/topP1/repetition1.05. Разные RNG и арифметика дают разную длительность WAV; по wall без учёта длительности ускорение не оцениваем.',
        '- Все вызовы последовательные, без параллельных сборок/моделей агента. Обычный ноутбук со сбалансированным питанием; температуры/частоты не фиксировались, кэши ОС/драйвера не очищались. Один проход не задаёт статистический доверительный интервал.',
        '- Host working set не включает полную GPU allocation; на интегрированной GPU память общая. Поля нельзя трактовать как полный расход RAM+VRAM.',
        '- Результат — полный WAV. Streaming и задержка первого streaming-фрагмента не измерялись.',
        '', '## Происхождение текстов и прослушивание','',
        'Плеер: audio-examples/qwen3-tts-benchmark-20261102/index.html — 16 сравнительных WAV. Четыре коротких повтора побитово совпали с первыми и оставлены для проверки времени в таблице, без дубликатов плееров. docker и gaming — точные прежние финальные ответы DeepSeek из сохранённого отчёта, без новых API-запросов. short — прежний контроль. iphone — подготовленный тест произношения, не ответ DeepSeek. Тексты не транслитерировались, pitch не менялся.',
        '', 'Whisper-small расшифровки всех16уникальных сравнительных WAV сохранены в JSON/плеере. В CPU gaming и Vulkan-talker docker Whisper зациклился на буквах, включая beam5; оконная проверка восстановила позднюю часть текста. Независимая GigaAM v3 CTC INT8 на первых6с восстановила слова: «ага теперь пазл сложился а флайф это» и «о это классика упаковка приложения со всеми зависимостями в единый». Поэтому вырожденный Whisper-вывод не считается доказательством несловесного TTS. Все исходные WAV сохранены.',
        '', 'Полные TTS WAV могут быть длиннее20с; офлайн проверка не меняет capture-лимит приложения. ASR не доказывает естественность или правильность английского произношения, человеческого прослушивания агент не проводил.',
        '', '## Vulkan: отдельный пакет библиотек','',
        'Исправленная llama/mtmd-часть собрана переносимым LLVM-MinGW в shared-режиме. Все GGML core/CPU/Vulkan DLL и libomp взяты из уже проверенного официального b12032 release той же ревизии. Vulkan SDK не устанавливался. Готовый пакет — .runtime/llama-qwen-tts-corrected-release-ggml/bin. CPU и оба Vulkan режима измерены именно на одном этом пакете; старый static CPU здесь не используется.',
        '', 'Попытка смешать один release Vulkan DLL с локально собранным GGML core закончилась при загрузке тензоров. Она сохранена как неудачная диагностика; фактическая причина ABI/сборки отдельно не локализована. Согласованный набор release GGML вместе с libomp успешно прошёл всю серию. Не путать первый .runtime/llama-qwen-tts-corrected-vulkan build с итоговым release-ggml пакетом.',
        '', f"Отдельная проверка сохранности: {data['preservation']['verifiedFileCount']} прежних файлов по SHA; подробности в JSON. В исходном исследовании проверены оба Gemma runtime, HF веса, старые GGUF/EXE и аудиопримеры. Целевые 3 TTS-теста прошли. Приложение и его TTS-заглушка не менялись.",
        '', '## Воспроизведение','', '```powershell',
        'pwsh -NoProfile -File ml/tts/build_voice_vulkan.ps1',
        'pwsh -NoProfile -File ml/tts/prepare_vulkan_bundle.ps1',
        "foreach ($engine in @('native-cpu','vulkan-talker','vulkan-all','python')) { pwsh -NoProfile -File ml/tts/run_benchmark.ps1 -Engine $engine }",
        '.\\.venv\\Scripts\\python.exe ml/tts/check_benchmark_audio.py',
        '.\\.venv\\Scripts\\python.exe ml/tts/diagnose_benchmark_asr.py',
        '.\\.venv\\Scripts\\python.exe ml/tts/check_benchmark_gigaam.py',
        'node --test tests/tts.test.cjs',
        '.\\ml\\tts\\.venv\\Scripts\\python.exe ml/tts/summarize_benchmark.py', '```', '',
        'Существующие WAV/результаты не перезаписываются; resume проверяет SHA. Метаданные библиотек/EXE/моделей, аргументы команд, сырые результаты и ограничения — в соседнем JSON. Старые модели, runtime, WAV и приложение сохранены.']
    REPORT.with_suffix('.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    cards=[]
    for case in config['cases']:
        if case['id']=='short-repeat':
            continue
        entries=[]
        for engine in ENGINES:
            row=next(item for item in data['results'] if item['engine']==engine and item['case']==case['id'])
            recognized=next((item['recognizedText'] for item in asr['results'] if item['id']==row['id']),None)
            transcript=f'<details><summary>Whisper: проверка разборчивости</summary><p>{html.escape(recognized)}</p></details>' if recognized else ''
            diagnostic=next((item for item in data['asrDiagnostics']['results'] if item['id']==row['id']),None)
            if diagnostic:
                transcript+=f'<details><summary>Дополнительная проверка ASR: beam5 и фрагменты</summary><p>{html.escape(diagnostic["beam5"])}</p>'+''.join(f'<p>{window["startSeconds"]:.0f}с: {html.escape(window["recognizedText"])}</p>' for window in diagnostic['independentWindows'])+'</details>'
                other=next(item for item in data['gigaamDiagnostics']['results'] if item['requestId']==row['id'])
                transcript+=f'<p><small>Whisper дал вырожденный вывод. Независимая GigaAM на первых 6с: {html.escape(other["text"])}</small></p>'
            entries.append(f'<div class="sample"><h3>{html.escape(LABELS[engine])}</h3><audio controls preload="metadata" src="{html.escape(Path(row["wav"]["path"]).name)}"></audio><small>Аудио {row["durationSeconds"]:.2f}с · синтез {row["synthesisSeconds"]:.2f}с · RTF {row["realTimeFactor"]:.2f} · ожидание {row["wallSeconds"]:.2f}с</small>{transcript}</div>')
        cards.append(f'<section><h2>{html.escape(CASE_LABELS[case["id"]])}</h2><p>{html.escape(case["text"])}</p><div class="grid">'+''.join(entries)+'</div></section>')
    page='<!doctype html><html lang="ru"><meta charset="utf-8"><title>Qwen TTS: CPU / Vulkan / Python</title><style>body{font:16px/1.5 system-ui;max-width:1150px;margin:32px auto;padding:0 24px;background:#f6f7f9;color:#24313d}section{background:white;border-radius:16px;margin:24px 0;padding:24px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:24px}audio{width:100%}h3{font-size:17px}small{color:#53616c}details{margin-top:10px}details p{font-size:14px}</style><h1>Qwen3-TTS 0.6B · Aiden</h1><p>Одинаковые тексты: Python FP32, исправленный C++ CPU и два режима Vulkan. Все записи завершены EOS. Разные RNG/арифметика меняют интонацию и длительность. RTF меньше — быстрее; значения выше1 означают медленнее воспроизведения. Первое ожидание Python включает запуск, затем модель остаётся в памяти; C++ здесь запускается заново.</p><p>Английские названия переданы как написаны. docker/gaming — сохранённые ответы DeepSeek; iphone — отдельная тестовая фраза.</p>'+''.join(cards)+'</html>'
    (FOLDER/'index.html').write_text(page,encoding='utf-8')
    (FOLDER/'README.md').write_text('\n'.join(lines[:12])+'\n\nОткройте index.html для всех плееров. Полный отчёт — docs/research/2026-11-02-qwen-tts-performance.md.\n',encoding='utf-8')
    print(json.dumps(data['summary'],ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
