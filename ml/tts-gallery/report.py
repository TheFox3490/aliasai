"""Verify completed experiments and render the current research report."""
import json
from pathlib import Path
import statistics
from complete import ROOT, HERE, BASE, STATE, CASES, load, sha

catalog=load(ROOT/'docs/research/2026-11-04-tts-gallery.json')
old=load(STATE/'preservation.json')
for path,digest in old.items():
    assert sha(ROOT/path)==digest, 'Historical media/record changed: '+path
records={r['id']:r for r in catalog['records']}
cohorts=catalog['analysis']['cohorts']['profiles']
assert len(cohorts)==28 and all(all(p['records'].values()) for p in cohorts)
full=catalog['analysis']['datasets'][0]
assert full['id']=='all6'
core=[p for p in full['profiles'] if p['id'].startswith('cohort/')]
assert len(core)==28 and all(p['complete'] and p['count']==6 for p in core)
assert all(len(p['quality'])==2 and all(q['count']==6 for q in p['quality']) for p in core)
new=[r for r in catalog['records'] if 'audio-examples/'+r['id'] not in old]
assert len(new)==56, 'Expected 54 missing samples plus two preserved Omni timing replays'
for r in new:
    assert sha(BASE/r['id'])==r['sha256'] and r['kind'] in ('sample','technical') and r['phrase'] in CASES
    # Independent source-field check: never substitute process wall/load time.
    raw=load((BASE/r['id']).with_suffix('.json'))
    if r['model']=='qwen17': seconds=raw['timing']['synthesisMs']/1000
    elif r['model']=='qwen06': seconds=raw['timing']['synthesisSeconds']
    elif r['model']=='moss': seconds=raw['synthesisAndSaveSeconds']
    else: seconds=raw['synthesisSeconds']
    assert abs(seconds-r['synthesisSeconds'])<1e-6, r['id']
    assert abs(seconds/r['duration']-r['rtf'])<1e-6, r['id']
    assert raw['wav']['sha256']==r['sha256'], r['id']
retired=load(STATE/'retired-html.json')
assert len(retired)==13 and all(not (ROOT/p).exists() for p in retired)
assert {p.relative_to(BASE).as_posix() for p in BASE.rglob('*.html')}=={'index.html','comparison/index.html'}

def ranks(values):
    return [statistics.mean(i+1 for i,x in enumerate(sorted(values)) if x==v) for v in values]

def correlation(points):
    if len(points)<3:return None
    x,y=ranks([a for a,b in points]),ranks([b for a,b in points])
    return statistics.correlation(x,y) if len(set(x))>1 and len(set(y))>1 else None

def fastest(dataset,backend=None):
    selected=[]
    for model in catalog['models']:
        candidates=[p for p in dataset['profiles'] if p['model']==model['id'] and p['complete'] and (backend is None or p['backend']==backend)]
        if candidates:
            p=min(candidates,key=lambda p:(p['medianRtf'],p['id']))
            selected.append({**p,'modelName':model['name']})
    return sorted(selected,key=lambda p:p['medianRtf'])

selected=fastest(full)
releases=catalog['analysis']['releases']['models']
rho=correlation([(releases[p['model']]['date'],p['medianRtf']) for p in selected])
replays=[]
for case in ('short','iphone'):
    folder=BASE/'omnivoice-cpu'
    previous=load(folder/f'native-f16-fa-fast-n16-{case}.json')
    replay=load(folder/f'probe-replay-n16-{case}.json')
    assert previous['parameters']==replay['parameters']
    replays.append({'case':case,'previousSeconds':previous['synthesisSeconds'],'replaySeconds':replay['synthesisSeconds'],
                    'sameWavSha256':previous['wav']['sha256']==replay['wav']['sha256'],
                    'previousWavSha256':previous['wav']['sha256'],'replayWavSha256':replay['wav']['sha256']})
qa={}
for target in ('project','portable'):
    p=ROOT/'artifacts/tts-gallery'/('checks-'+target+'.json')
    if p.exists():
        checks=load(p)
        if checks['inventory']==len(records) and checks['decodedMedia']==len(records) and Path(checks['targetHtml']).is_file() and sha(Path(checks['targetHtml']))==checks['htmlSha256'] and Path(checks['targetHtml']).read_text(encoding='utf-8')==(BASE/'comparison/index.html').read_text(encoding='utf-8'):
            qa[target]=checks
data={'date':'2026-11-04','newWavs':len(new),'totalWavs':len(records),'preservedWavs':sum(p.endswith('.wav') for p in old),
      'preservedFiles':len(old),'removedHtml':list(retired),'cohorts':cohorts,'fastestAll6':selected,'spearmanAll6':rho,
      'newRecords':[{'id':r['id'],'sha256':r['sha256'],'synthesisSeconds':r['synthesisSeconds'],'durationSeconds':r['duration'],'rtf':r['rtf']} for r in new],
      'controlledAsr':load(BASE/'completion-asr/asr-results.json'),'timingReplays':replays,'playerChecks':qa,
      'sileroNormalization':load(BASE/'silero-tts-v5_6-ru/text-normalization-completion.json')}
report=ROOT/'docs/research/2026-11-04-tts-completion'
report.with_suffix('.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
lines=['# Дополнение общего сравнения TTS · 4 ноября 2026','',
       f'Сгенерировано **54 недостающих примера и 2 контрольных повтора** ({len(new)} новых WAV). Общий каталог: **{len(records)} файлов, 8 моделей**. Все **28 основных профилей × 6 одинаковых текстов = 168 измерений** заполнены. '
       'Существовавшие записи повторно не генерировались, если подходящий файл уже был в другой серии с теми же настройками. Список выбранных WAV закреплён в `ml/tts-gallery/cohorts.json`.', '',
       'Общий плеер: `audio-examples/comparison/index.html`. Переносимый комплект: `artifacts/aliasai-tts-gallery.zip`; распаковать полностью и открыть index.html. '
       'Удалены 13 старых отдельных HTML-плееров, их генерация отключена. В корне audio-examples осталась только короткая ссылка на общий плеер.', '',
       '## Что дополнено','', '| Модель | Новых WAV |','|---|---:|']
for model in catalog['models']:
    lines.append(f"| {model['name']} | {sum(r['model']==model['id'] for r in new)} |")
lines+=['','Шесть исходных фраз: компас; iPhone/GitHub/TypeScript; Docker; Half-Life/Valve/Steam Deck; RTX 3070/4070 и 8 ГБ; 2026/12/25%/3,14. '
        'Без внешней транслитерации, подсказок произношения и развёртывания чисел. Seed42. Исторические повторы и seed43 доступны отдельно. '
        'Референс клонирования — синтетический русский Qwen Aiden. Фраза про компас совпадает с его текстом и служит контролем клонирования; остальные пять не повторяют текст образца.', '',
        '## Контроль изменения условий','',
        'У новых фраз OmniVoice время оказалось заметно иным, чем в старой серии. Поэтому отдельно повторена прежняя пара компас/iPhone, те же веса/runtime/референс/параметры, 16 шагов. '
        'Эти два probe-WAV сохранены как технические контроли и не заменяют старые измерения в рейтинге. Аппаратура и схема питания проверены: i7-1355U, Iris Xe, 32 ГБ, Balanced. '
        'Конкретную причину различий (кеши, фон, частоты, нагрев) этот опыт не изолирует.', '',
        '| Фраза | Прежний синтез, с | Контрольный синтез, с | Побитовое совпадение WAV |','|---|---:|---:|---|',
        *[f"| {r['case']} | {r['previousSeconds']:.3f} | {r['replaySeconds']:.3f} | {'да' if r['sameWavSha256'] else 'нет'} |" for r in replays], '',
        '## Скорость на полном наборе','',
        'Ниже самый быстрый из измеренных **полных** профилей каждой модели; разные настройки не усредняются. RTF — синтез / длительность WAV; меньше — быстрее. '
        'Загрузка модели и общий запуск процесса исключены; MOSS включает запись WAV. Первые запросы/прогрев не вычёркиваются.', '',
        '| Место | Модель | Дата версии | Backend | Медиана RTF | Синтез, медиана, с | Профиль |','|---:|---|---|---|---:|---:|---|']
for i,p in enumerate(selected,1):
    lines.append(f"| {i} | {p['modelName']} | {releases[p['model']]['date']} | {p['backend']} | {p['medianRtf']:.3f} | {p['medianSynthesisSeconds']:.2f} | {p['id']} |")
lines+=['',f'Спирмен дата–RTF для этих восьми точек: **{rho:.3f}**. Даты источников закреплены в releases.json; одноимённые семейства не датируются по первому релизу бренда. '
        'Эта корреляция не доказывает влияние возраста модели на скорость: разные размеры, движки и точности, связанные варианты Qwen и мало наблюдений.', '',
        'Серия дополняет исторические измерения, а не создаёт новый контролируемый одновременный бенчмарк. Фон/нагрев ноутбука и холодность отдельных запросов могли различаться. '
        'CosyVoice CPU использует медленный portable runtime: это рабочий контроль, а не потолок оптимизированного Intel CPU. Режимы CPU/Vulkan и другие полные профили доступны в HTML.', '',
        '## Проверка текста и качество','',
        'Все 168 выбранных записей заново проверены GigaAM v3 CTC INT8 и Whisper small INT8, beam5. Побитово одинаковые WAV распознаются один раз и связываются по SHA-256. '
        'Полный WAV, русский язык, без VAD, текста-подсказки, списка слов и истории. Синтез и ASR выполнялись последовательно, без одновременной загрузки моделей.', '',
        'WER/CER вычислены относительно исходного ввода: регистр, пунктуация, ё/е игнорируются; числа и латиница не переписываются. '
        'В таблице микроусреднение по всем словам/символам шести фраз, а не среднее процентов. CER включает нормализованные пробелы. Возможны значения выше 100%.', '',
        '| Выбранный скоростной профиль | GigaAM WER / CER | Whisper WER / CER |','|---|---:|---:|']
for p in selected:
    q={a['engine']:a for a in p['quality']}
    lines.append(f"| {p['modelName']} | {100*q['gigaam']['wer']:.1f}% / {100*q['gigaam']['cer']:.1f}% | {100*q['whisper']['wer']:.1f}% / {100*q['whisper']['cer']:.1f}% |")
lines+=['', '**Это диагностика цепочки TTS→ASR, не рейтинг естественности речи.** Ошибки распознавателя, запись чисел словами/цифрами и латинские названия влияют на проценты. '
        'Whisper может восстановить ожидаемое число из неверно произнесённого аудио. Акцент, ударения, интонацию, запинки и точное чтение дроби необходимо оценивать прослушиванием. '
        'Silero штатно удаляет латиницу и цифры: его высокая скорость не означает полного чтения исходника. В HTML это отмечено и есть фильтр исключения таких профилей.', '',
        'Субъективные впечатления от ранее прослушанных примеров сохранены отдельно в карточках моделей. Новые записи предоставлены для прослушивания; автоматическая проверка не подменяет новые слуховые оценки.', '',
        '## Воспроизведение','', 'См. `ml/tts-gallery/README.md`: complete.py → prepare_asr.py → check_number_probes.py → build.py --zip → report.py → Electron smoke. '
        'План возобновляемый; команды, логи, общее ожидание и сохранность исходных WAV/JSON — в artifacts/tts-completion. Время процесса не выдаётся за время синтеза.', '',
        f"Проверена неизменность {sum(p.endswith('.wav') for p in old)} прежних WAV и {len(old)} файлов суммарно (WAV + индивидуальные JSON). SHA новых файлов и исходные измерения — в JSON этого отчёта. Модельные веса, версии runtime и исходные SHA находятся в индивидуальных метаданных и model-lock/native-lock соответствующих экспериментов. TTS в приложение пока не интегрирован.", '']
lines+=['## Проверка плеера','',
        f"Обе версии (рабочая папка и распакованный ZIP) прошли Electron file:// smoke: декодирование всех {len(records)} WAV, play/pause/seek, A/B и очередь, фильтры/пагинация, 28 полных профилей с двумя ASR, даты/ранги/выбор CPU/Vulkan и размеры 1440×1000/1100×760. Сохранены SHA проверенных HTML и отдельные checks-project/checks-portable.json в artifacts/tts-gallery." if len(qa)==2 else 'Проверки рабочего плеера и распакованного ZIP ещё не зафиксированы для текущего HTML. После smoke сохранить checks-project/checks-portable.json и повторить report.py.', '']
report.with_suffix('.md').write_text('\n'.join(lines),encoding='utf-8')
gallery=ROOT/'docs/research/2026-11-04-tts-gallery.md'
gallery.write_text('# Общий плеер TTS\n\n'+f'Текущий каталог: {len(records)} WAV, восемь моделей. Дополнены 28 полных профилей на шести общих текстах; все 168 измерений проверены двумя ASR.\n\n'
                  'Полная актуальная сводка: [Дополнение сравнения TTS](2026-11-04-tts-completion.md). Данные плеера: 2026-11-04-tts-gallery.json.\n\n'
                  'Открыть audio-examples/comparison/index.html; portable — artifacts/aliasai-tts-gallery.zip. A/B, перемотка, очередь, все WAV/история/части потока, ASR под спойлерами, даты и скорость CPU/Vulkan, полный набор6/обычная речь4/общие2/числа2. '
                  'Персональных обращений в плеере нет. Старые 13 отдельных HTML удалены; общий плеер и корневая ссылка сохранены.\n',encoding='utf-8')
print(json.dumps({'newWavs':len(new),'totalWavs':len(records),'profiles':len(core),'spearman':rho}))
