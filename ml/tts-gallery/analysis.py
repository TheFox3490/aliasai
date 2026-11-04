"""Comparable historical speed profiles; no averaging across runtimes or texts."""
from collections import defaultdict
import json
import math
from pathlib import Path
import re
import statistics

DATASETS = [
    {'id': 'all6', 'title': 'Все 6 фраз: речь, названия, RTX и числа', 'cases': ['short', 'iphone', 'docker', 'gaming', 'hardware', 'numbers']},
    {'id': 'shared2', 'title': 'Общие 2 фразы: компас + iPhone', 'cases': ['short', 'iphone']},
    {'id': 'speech4', 'title': '4 фразы: компас, iPhone, Docker, игры', 'cases': ['short', 'iphone', 'docker', 'gaming']},
    {'id': 'numbers2', 'title': 'Стресс-тест: RTX + числа', 'cases': ['hardware', 'numbers']},
]
CASES = {'short', 'iphone', 'docker', 'gaming', 'hardware', 'numbers'}

def profile_key(row):
    stem = re.sub(r'-(short|iphone|docker|gaming|hardware|numbers)(?=-s\d+$|$)', '', row['name'])
    return row['model'] + '/' + row['sourceFolder'] + '/' + stem

def build_analysis(rows, releases):
    cohorts = json.loads((Path(__file__).parent / 'cohorts.json').read_text(encoding='utf-8'))
    curated = {}
    by_id = {r['id']:r for r in rows}
    for profile in cohorts['profiles']:
        selected = []
        for case, identifier in profile['records'].items():
            if identifier is None: continue
            row = by_id[identifier]
            assert row['model'] == profile['model'] and row['phrase'] == case
            assert identifier not in curated, 'WAV selected in multiple curated profiles'
            curated[identifier] = 'cohort/' + profile['id']
            selected.append(row)
        # Explicit cross-series reuse must retain the same measured settings.
        for key in ('backend','precision','voice','steps','threads','sampleRate'):
            assert len({str(r[key]) for r in selected}) <= 1, (profile['id'], key)
    groups = defaultdict(list)
    for row in rows:
        if row['kind'] != 'sample' or row['repeat'] or row['transformed'] or row['phrase'] not in CASES:
            continue
        if str(row['seed']) != '42' or row['synthesisSeconds'] is None:
            continue
        assert row['duration'] > 0 and math.isfinite(row['synthesisSeconds']) and row['synthesisSeconds'] > 0
        groups[curated.get(row['id'], profile_key(row))].append(row)
    datasets = []
    for dataset in DATASETS:
        profiles = []
        required = set(dataset['cases'])
        for identifier, group in sorted(groups.items()):
            selected = [r for r in group if r['phrase'] in required]
            if not selected:
                continue
            assert len({r['phrase'] for r in selected}) == len(selected), 'Duplicate phrase in one profile: ' + identifier
            first = selected[0]
            rtfs = [r['synthesisSeconds'] / r['duration'] for r in selected]
            # Silero's raw Latin-name input is known to lose words in its own frontend.
            lost=[]
            if first['model']=='silero':
                if any(re.search(r'[A-Za-z]',r['text']) for r in selected): lost.append('латинские слова')
                if any(re.search(r'[0-9]',r['text']) for r in selected): lost.append('цифры')
            loss=bool(lost)
            label = first['profile']
            if 'run-vulkan-talker' in first['name']: label = 'Vulkan: основная модель · ' + label
            elif 'run-vulkan-all' in first['name']: label = 'Vulkan: модель + декодер · ' + label
            elif 'run-native-cpu' in first['name']: label = 'C++ · ' + label
            elif first['model'] == 'moss': label = 'ONNX · ' + label
            quality = []
            for engine in ('gigaam','whisper'):
                scores = [a['metrics'] for r in selected for a in r['asr'] if a['kind']==engine and a.get('controlled') and a.get('metrics')]
                if scores:
                    quality.append({'engine':engine, 'count':len(scores), 'wer':sum(s['wordErrors'] for s in scores)/sum(s['words'] for s in scores),
                                    'cer':sum(s['charErrors'] for s in scores)/sum(s['chars'] for s in scores)})
            profiles.append({'id': identifier, 'model': first['model'], 'backend': first['backend'], 'label': label, 'quality':quality,
                'complete': {r['phrase'] for r in selected} == required, 'cases': [r['phrase'] for r in selected],
                'missing': sorted(required - {r['phrase'] for r in selected}), 'count': len(selected),
                'recordIds': [r['id'] for r in selected], 'medianRtf': statistics.median(rtfs),
                'medianSynthesisSeconds': statistics.median(r['synthesisSeconds'] for r in selected),
                'medianAudioSeconds': statistics.median(r['duration'] for r in selected), 'rangeRtf': [min(rtfs), max(rtfs)],
                'timeLabels': sorted({r['timeLabel'] for r in selected}), 'contentLoss': loss,
                'warning': 'Штатная подготовка Silero удаляет '+ ' и '.join(lost)+'. Замер не означает полного озвучивания исходного текста.' if loss else '',
                'measurements': [{'id': r['id'], 'phrase': r['phrase'], 'series':r.get('measurementSeries'), 'seconds': r['synthesisSeconds'], 'audioSeconds': r['duration'], 'rtf': rtfs[i]} for i,r in enumerate(selected)]})
        datasets.append({**dataset, 'profiles': profiles})
    replay_notes=[]
    for case,title in [('short','компас'),('iphone','iPhone')]:
        old=by_id.get('omnivoice-cpu/native-f16-fa-fast-n16-'+case+'.wav')
        replay=by_id.get('omnivoice-cpu/probe-replay-n16-'+case+'.wav')
        if old and replay:
            replay_notes.append(f"{title}: {old['synthesisSeconds']:.2f} → {replay['synthesisSeconds']:.2f} с, WAV {'побитово совпал' if old['sha256']==replay['sha256'] else 'отличается'}")
    return {'releases': releases, 'datasets': datasets, 'cohorts': cohorts,
        'methodology': [
            'Только основные полные записи, исходный ввод, seed42. Повторы, рабочие копии, история, обрезки, части потока и внешняя подготовка текста исключены.',
            'Медиана RTF = медиана отношений время синтеза / длительность WAV. Один замер на фразу в каждом профиле. Смешивания разных голосов, движков, потоков и шагов внутри профиля нет.',
            'Для 28 основных профилей задан явный список исходных WAV в cohorts.json: одинаковые настройки из разных серий связаны без повторной генерации и без подмены замеров. Новые и исторические измерения различаются по дате/метаданным.',
            'Образец клонирования — синтетический русский Qwen Aiden, не запись человека. Короткая фраза про компас совпадает с текстом этого образца: это контроль клонирования, не новый текст для таких профилей. Остальные пять фраз отличаются от образца.',
            'WER/CER — расхождение нового полного ASR с исходным текстом, а не рейтинг звучания TTS. Общая проверка: GigaAM CTC INT8 и Whisper small INT8 beam5, без подсказок и VAD. Игнорируются регистр, пунктуация и ё/е; числа и латиница не переписываются. Процент может превышать 100; записи и дроби нужно прослушивать.',
            'Seed42 — начальный seed запроса. Официальный VoxCPM2 CPU использует штатный retry_badcase: возможные внутренние повторные попытки/следующие seed сохранены в generation.attempts, их время входит в общий синтез. Ручного отбора удачных дублей нет.',
            'Профиль участвует в рейтинге только при наличии всех фраз выбранного набора. По умолчанию показан самый быстрый из таких измеренных профилей модели; его можно заменить вручную.',
            'Первый запрос не вырезан: возможны прогрев/кодирование образца внутри синтеза. Загрузка модели и полный запуск процесса не подмешиваются; MOSS включает сохранение WAV, что указано в таблице.',
            'CosyVoice CPU измерен на совместимом portable runtime. Это конкретная медленная сборка, а не предел оптимизированного Intel CPU; native-lock сохранён и профиль подписан отдельно.',
            'Сравнение разных backend/точностей/голосов и исторических условий описательное. Два общих текста не измеряют всю производительность модели. Потеря слов Silero отмечена отдельно.',
            'Коэффициент Спирмена связывает дату с RTF выбранных профилей. Равные даты получают средние ранги; Qwen0.6B/1.7B — один релиз. Малый набор и зависимые точки не доказывают причинность или общий тренд рынка.',
            *(['Контрольные повторы OmniVoice, 16 шагов: '+ '; '.join(replay_notes)+'. Веса и параметры не менялись. Эти технические повторы не заменяют прежние замеры в рейтинге; конкретная причина разницы во времени (кеши/фон/частоты/нагрев) не изолирована.'] if replay_notes else [])
        ]}
