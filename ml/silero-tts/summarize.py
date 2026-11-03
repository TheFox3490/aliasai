"""Export a reproducible Silero experiment and an offline listening comparison."""
from pathlib import Path
import hashlib
import html
import json
import statistics
import wave

ROOT=Path(__file__).resolve().parents[2]
FOLDER=ROOT/'audio-examples/silero-tts-v5_6-ru'
REPORT=ROOT/'docs/research/2026-11-03-silero-tts-cpu'
SPEAKERS=('eugene','aidar','baya','kseniya','xenia')


def load(path):return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()


def stats(rows):
    good=[row for row in rows if row['status']=='ok']
    distinct=[row for row in good if row['case']['id']!='short-repeat']
    warm=[row for row in distinct if not row['coldModel']]
    short=next((row for row in good if row['case']['id']=='short'),None)
    repeat=next((row for row in good if row['case']['id']=='short-repeat'),None)
    return {'count':len(rows),'success':len(good),'medianRtfDistinct':statistics.median(row['realTimeFactor'] for row in distinct),
        'medianRtfWarmDistinct':statistics.median(row['realTimeFactor'] for row in warm) if warm else None,
        'warmSynthesisRangeSeconds':[min(row['synthesisSeconds'] for row in good if not row['coldModel']),max(row['synthesisSeconds'] for row in good if not row['coldModel'])],
        'peakWorkingSetGiB':max(row['memory']['peakWorkingSetBytes'] for row in good)/1073741824,
        'firstReadyToWavSeconds':short['readyToWavSeconds'] if short else None,
        'repeatSameWav':short['wav']['sha256']==repeat['wav']['sha256'] if short and repeat else None}


def main():
    rows=[]
    for path in sorted(FOLDER.glob('*.json')):
        result=load(path)
        if result.get('group') not in ('bench','voices','listening','adapted'):continue
        if result['status']=='ok':
            wav=ROOT/result['wav']['path']
            assert sha(wav)==result['wav']['sha256']
            with wave.open(str(wav),'rb') as reader:
                assert (reader.getnchannels(),reader.getsampwidth(),reader.getframerate())==(1,2,result['sampleRate'])
                assert reader.getnframes()==result['wav']['samples']
        rows.append(result)
    assert len(rows)==61 and all(row['status']=='ok' for row in rows)
    def get(group,speaker,rate,threads,case):
        return next(row for row in rows if row['group']==group and row['speaker']==speaker and row['sampleRate']==rate and row['threads']==threads and row['case']['id']==case)
    normalization=load(FOLDER/'text-normalization.json')
    assert all(item['matchesUninstrumentedWav'] for item in normalization['cases'])
    asr=load(FOLDER/'asr-results.json');assert len(asr['results'])==15 and not asr['errors']
    qwen_file=ROOT/'docs/research/2026-11-02-qwen-tts-performance.json'
    qwen=load(qwen_file)
    for row in qwen['results']:
        assert sha(ROOT/row['wav']['path'])==row['wav']['sha256']
    profiles={}
    for group in ('bench','adapted'):
        for rate in (24000,48000):
            for threads in ((4,8) if group=='bench' else (4,)):
                selected=[row for row in rows if row['group']==group and row['sampleRate']==rate and row['threads']==threads]
                assert len(selected)==5
                profiles[f'{group}-{rate}-t{threads}']=stats(selected)
    data={'date':'2026-11-03','modelLock':load(ROOT/'ml/silero-tts/model-lock.json'),
        'runtimeLockSha256':sha(ROOT/'ml/silero-tts/uv.lock'),'machine':load(ROOT/'artifacts/silero-machine.json'),
        'methodology':'Sequential single pass per CPU profile; same frozen raw texts as Qwen, plus explicit separate Cyrillic-name and pure-Russian listening probes. Vendor package defaults, seed42, no pitch/volume/tempo postprocessing. First call includes JIT/normalization warmup. Desktop frequency/temperature/background OS load uncontrolled. Qwen timings are historical, not simultaneous and not a precision/voice matched experiment.',
        'results':rows,'profiles':profiles,'normalization':normalization,'asr':asr,
        'qwenReference':{'report':'docs/research/2026-11-02-qwen-tts-performance.json','sha256':sha(qwen_file),'summary':qwen['summary']},
        'pronunciationConfig':load(ROOT/'ml/silero-tts/pronunciation-cases.json'),
        'preservation':load(FOLDER/'preservation.json'),
        'limitations':['Raw Latin names are removed by the vendor normalizer, so those cases do NOT constitute successful full-input narration and wall speedups against Qwen are not meaningful.',
            'Cyrillic-name variants change the written input and are separately labelled. Their timing run was slower even for the identical short-repeat control; cannot attribute the whole difference to transliteration.',
            'ASR does not assess naturalness, stress or timbre; no human listening by agent. Synchronous Silero completion is not a Qwen codec EOS check.',
            'Standalone experiment only; no app integration, native engine changes or user data writes.']}
    REPORT.with_suffix('.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    lines=['# Silero TTS v5_6_ru: CPU и прослушивание','',
        'Silero на нашем CPU генерирует речь быстрее воспроизведения после прогрева. Основное ограничение: русская модель **удаляет латинские слова**. Исходные тесты сохранены; рядом отдельные варианты с кириллическими именами. Качество пяти голосов и ударений оценить в плеере.','',
        '## Скорость','',
        '| Профиль Eugene | Медиана RTF, 4 текста | Медиана прогретых, 3 текста | Прогретый синтез, с | Первый готовый WAV, с | Пик RSS, ГиБ |',
        '|---|---:|---:|---:|---:|---:|']
    for key,entry in profiles.items():
        low,high=entry['warmSynthesisRangeSeconds']
        lines.append(f"| {key} | {entry['medianRtfDistinct']:.3f} | {entry['medianRtfWarmDistinct']:.3f} | {low:.3f}–{high:.3f} | {entry['firstReadyToWavSeconds']:.2f} | {entry['peakWorkingSetGiB']:.2f} |")
    lines += ['', 'RTF = время apply_tts / длительность WAV; меньше1 быстрее воспроизведения. Первый WAV включает импорты/SHA/загрузку/первую генерацию внутри процесса, но не время запуска интерпретатора до BOOT. Импорты, загрузка, синтез и запись разделены в JSON. Первые короткие вызовы имеют JIT/normalizer overhead; повтор без перезагрузки сохранён отдельно.',
        '', 'bench — исходный текст; adapted — явная замена названий кириллицей. В дополнительной серии выросла задержка даже у идентичного short-repeat; это не доказательство стоимости замены имён. Температуры/частоты/фон ОС не фиксировались, один проход не даёт статистического интервала. Во время измерений агент не запускал другие модели или сборки.',
        '', 'Qwen из предыдущего отчёта: Python FP32 RTF10.13, исправленный C++ CPU4.23, полный Vulkan2.72. Это историческая практическая справка, с другими голосом/моделью/точностью. Из-за удаления латиницы нельзя выдавать разницу полного wall за ускорение озвучки исходного текста. На кириллических вариантах сохранено содержимое, но написание уже другое.',
        '', '## Латинские названия: подтверждённое удаление','',
        'Наблюдатель вокруг штатного prepare_text_input передавал исходный результат без изменений; все4 контрольных WAV побитово совпали с неинструментированным бенчмарком. Трассы и фактические нормализованные строки сохранены в JSON.',
        '', '| Вход | После штатного фильтра |','|---|---|']
    for item in normalization['cases']:
        if item['id']=='short':continue
        normalized=' '.join(call['sentence'] for call in item['normalizerCalls'])
        lines.append('| '+item['rawText'].replace('|','\\|')+' | '+normalized.replace('|','\\|')+' |')
    lines += ['', 'Пропадают Docker, Half-Life, Valve, Steam Deck, VR/Index, iPhone, GitHub, TypeScript. Это поведение штатного пакета; вход приложения/веса не исправлялись. Для отдельной демонстрации pronunciation-cases.json явно заменяет их на Докер/Халф-Лайф/Вэлв/Стим Дек/виар/Индекс/Айфон/Гитхаб/Тайпскрипт. Это ручные подсказки, а не утверждение об идеальной английской фонетике.',
        '', '## Прослушивание и проверки','',
        'Откройте audio-examples/silero-tts-v5_6-ru/index.html. Голоса: Eugene, Aidar, Baya, Kseniya, Xenia; русские фразы48кГц/4потока, сравнение с Qwen24кГц и явные кириллические варианты. Одинаковые короткие повторы не показаны повторными плеерами.',
        '', '61 измерение/пример:20 исходной CPU-матрицы,16 других голосов на исходных текстах,15 русских реплик для пяти голосов,10 кириллических вариантов. Отдельный первый smoke не входит в матрицу. Все вызовы apply_tts вернули непустую волну без NaN/Inf; ограничения token/EOS Qwen к Silero не применяются. Проверены SHA/PCM16/mono/длина. Внутренние смысловые пропуски не считать успешным чтением всего текста только по валидному WAV.',
        '', '15 выбранных реплик проверены независимой GigaAM без подсказок после замеров. ASR одинаково расшифровала текст про термопасту у всех пяти голосов; исходные латинские названия исчезли и в ASR, кириллические имена появились. Ударения/эмоциональность/естественность и точность имён оценить на слух, ASR этого не доказывает. Агент не проводил человеческого прослушивания.',
        '', 'Веса148МБ, SHA04cc9b1d08ce38bcaa9d02c488d80d3e6806d17f7eaa7c95982f36a3cbf50b2e. Каталог закреплён на e382298387332f2bf461fe6eadfde99104611b0c. URL веса не версионирован; первый файл закреплён SHA, последующие запуски отказываются принимать другой. Official torch.package PackageImporter, CPU PyTorch2.10.0+cpu/Python3.12.12, отдельный uv.lock; окружения Qwen/ASR не менялись.',
        '', '## Лицензия и источники','',
        'Сохранённый файл LICENSE upstream имеет заголовок Attribution-NonCommercial-ShareAlike 4.0 International; badge/текст README называют CC BY-NC. Оба снимка сохранены с SHA. Текущий этап — отдельный локальный эксперимент, модель в приложение не включена.',
        '', f'- [Каталог](https://github.com/snakers4/silero-models/blob/{data["modelLock"]["catalogRevision"]}/models.yml).',
        f'- [README и интерфейс](https://github.com/snakers4/silero-models/blob/{data["modelLock"]["catalogRevision"]}/README.md).',
        f'- [LICENSE](https://github.com/snakers4/silero-models/blob/{data["modelLock"]["catalogRevision"]}/LICENSE).',
        '', '## Повторение','', '```powershell','uv sync --project ml/silero-tts --frozen --python 3.12 --link-mode copy',
        '.\\ml\\silero-tts\\.venv\\Scripts\\python.exe ml/silero-tts/prepare.py',
        'pwsh -NoProfile -File ml/silero-tts/run.ps1 -Mode All',
        '.\\ml\\silero-tts\\.venv\\Scripts\\python.exe ml/silero-tts/trace_text.py',
        '.\\.venv\\Scripts\\python.exe ml/silero-tts/check_audio.py',
        '.\\ml\\silero-tts\\.venv\\Scripts\\python.exe ml/silero-tts/summarize.py','```', '',
        'Это отдельный этап поверх уже подготовленных Qwen/ASR и прежних WAV. Resume генерации сверяет SHA и не затирает результаты. Плеер ссылается на прежние Qwen WAV; они не генерировались заново. Подробные исходные тексты, сырые метрики, подписи интерфейса, SHA и ограничения сохранены в соседнем JSON.']
    REPORT.with_suffix('.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    recognized={item['requestId']:item['text'] for item in asr['results']}
    def player(row,label,reference=False):
        if reference:
            source='../qwen3-tts-benchmark-20261102/'+Path(row['wav']['path']).name
            seconds=row['synthesisSeconds'];duration=row['durationSeconds'];rtf=row['realTimeFactor'];extra=''
        else:
            source=Path(row['wav']['path']).name;seconds=row['synthesisSeconds'];duration=row['wav']['durationSeconds'];rtf=row['realTimeFactor']
            extra=f'<details><summary>ASR: слова</summary><p>{html.escape(recognized[row["id"]])}</p></details>' if row['id'] in recognized else ''
        return f'<article><h3>{html.escape(label)}</h3><audio controls preload="metadata" src="{html.escape(source)}"></audio><small>Аудио {duration:.2f}с · синтез {seconds:.3f}с · RTF {rtf:.3f}</small>{extra}</article>'
    sections=['<section><h2>Пять голосов: одна русская реплика</h2><p>'+html.escape(get('listening','eugene',48000,4,'thermopaste')['text'])+'</p><div class="grid">'+''.join(player(get('listening',speaker,48000,4,'thermopaste'),speaker.capitalize()) for speaker in SPEAKERS)+'</div></section>']
    for case in ('compass-full','homographs'):
        row=get('listening','eugene',48000,4,case)
        sections.append('<section><h2>'+('Связная русская речь' if case=='compass-full' else 'Омографы: ударения оценить на слух')+'</h2><p>'+html.escape(row['text'])+'</p><div class="grid">'+''.join(player(get('listening',speaker,48000,4,case),speaker.capitalize()) for speaker in SPEAKERS)+'</div></section>')
    for case in ('short','docker','gaming','iphone'):
        silero=get('bench','eugene',24000,4,case)
        comparison=[row for row in qwen['results'] if row['case']==case and row['engine'] in ('python','vulkan-all')]
        normalized=next(item for item in normalization['cases'] if item['id']==case)
        note='<p class="notice">Silero фактически передаёт в синтез: '+html.escape(' '.join(item['sentence'] for item in normalized['normalizerCalls']))+'</p>' if case!='short' else ''
        section='<section><h2>Исходный текст: '+html.escape(case)+'</h2><p>'+html.escape(silero['text'])+'</p>'+note+'<div class="grid">'+player(silero,'Silero Eugene · CPU24кГц')+''.join(player(row,'Qwen Aiden · '+('Python CPU' if row['engine']=='python' else 'Vulkan'),True) for row in comparison)+'</div>'
        if case!='short':
            adapted=get('adapted','eugene',48000,4,case)
            section+='<details open><summary>Отдельный вариант: имена написаны кириллицей</summary><p>'+html.escape(adapted['text'])+'</p>'+player(adapted,'Silero Eugene · с подсказками48кГц')+'</details>'
        sections.append(section+'</section>')
    page='<!doctype html><html lang="ru"><meta charset="utf-8"><title>Silero TTS: пять голосов и сравнение с Qwen</title><style>body{font:16px/1.5 system-ui;max-width:1150px;margin:32px auto;padding:0 24px;background:#f5f7f9;color:#24313d}section{background:white;padding:24px;border-radius:16px;margin:24px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:24px}audio{width:100%}h3{font-size:17px}small{color:#56616c}.notice{background:#fff0ca;padding:14px;border-radius:8px}details{margin-top:12px}</style><h1>Silero TTS v5_6_ru · локальный CPU</h1><p>Все пять голосов, русская речь и те же тексты, что в Qwen. Прогретый Silero быстрее воспроизведения; первый вызов включает загрузку и JIT. Синтез без изменения громкости, темпа или высоты после модели.</p><p class="notice">Русская модель удаляет латинские названия. Сырой тест сохранён, а кириллические подсказки показаны отдельно. ASR не оценивает тембр, ударения или точность английской фонетики. Qwen ниже — прежние сохранённые записи.</p>'+''.join(sections)+'<script>document.querySelectorAll("audio").forEach(a=>a.addEventListener("play",()=>document.querySelectorAll("audio").forEach(b=>{if(a!==b)b.pause()})))</script></html>'
    (FOLDER/'index.html').write_text(page,encoding='utf-8')
    (FOLDER/'README.md').write_text('Откройте index.html: пять голосов Silero, русские реплики, исходные латинские названия и отдельно кириллические подсказки.\n\nПолный отчёт: docs/research/2026-11-03-silero-tts-cpu.md. Ни одна старая запись Qwen не заменялась.\n',encoding='utf-8')
    print(json.dumps(profiles,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
