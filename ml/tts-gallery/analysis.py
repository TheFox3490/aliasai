"""Comparable historical speed profiles; no averaging across runtimes or texts."""
from collections import defaultdict
import math
import re
import statistics

DATASETS = [
    {'id': 'shared2', 'title': 'Общие 2 фразы: компас + iPhone', 'cases': ['short', 'iphone']},
    {'id': 'speech4', 'title': '4 фразы: компас, iPhone, Docker, игры', 'cases': ['short', 'iphone', 'docker', 'gaming']},
    {'id': 'numbers2', 'title': 'Стресс-тест: RTX + числа', 'cases': ['hardware', 'numbers']},
]
CASES = {'short', 'iphone', 'docker', 'gaming', 'hardware', 'numbers'}

def profile_key(row):
    stem = re.sub(r'-(short|iphone|docker|gaming|hardware|numbers)(?=-s\d+$|$)', '', row['name'])
    return row['model'] + '/' + row['sourceFolder'] + '/' + stem

def build_analysis(rows, releases):
    groups = defaultdict(list)
    for row in rows:
        if row['kind'] != 'sample' or row['repeat'] or row['transformed'] or row['phrase'] not in CASES:
            continue
        if str(row['seed']) != '42' or row['synthesisSeconds'] is None:
            continue
        assert row['duration'] > 0 and math.isfinite(row['synthesisSeconds']) and row['synthesisSeconds'] > 0
        groups[profile_key(row)].append(row)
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
            loss = first['model'] == 'silero' and bool(required & {'iphone', 'docker', 'gaming'})
            label = first['profile']
            if 'run-vulkan-talker' in first['name']: label = 'Vulkan: основная модель · ' + label
            elif 'run-vulkan-all' in first['name']: label = 'Vulkan: модель + декодер · ' + label
            elif 'run-native-cpu' in first['name']: label = 'C++ · ' + label
            elif first['model'] == 'moss': label = 'ONNX · ' + label
            profiles.append({'id': identifier, 'model': first['model'], 'backend': first['backend'], 'label': label,
                'complete': {r['phrase'] for r in selected} == required, 'cases': [r['phrase'] for r in selected],
                'missing': sorted(required - {r['phrase'] for r in selected}), 'count': len(selected),
                'recordIds': [r['id'] for r in selected], 'medianRtf': statistics.median(rtfs),
                'medianSynthesisSeconds': statistics.median(r['synthesisSeconds'] for r in selected),
                'medianAudioSeconds': statistics.median(r['duration'] for r in selected), 'rangeRtf': [min(rtfs), max(rtfs)],
                'timeLabels': sorted({r['timeLabel'] for r in selected}), 'contentLoss': loss,
                'warning': 'Штатная подготовка Silero удаляет латинские слова. Замер не означает полного озвучивания исходного текста.' if loss else '',
                'measurements': [{'id': r['id'], 'phrase': r['phrase'], 'seconds': r['synthesisSeconds'], 'audioSeconds': r['duration'], 'rtf': rtfs[i]} for i,r in enumerate(selected)]})
        datasets.append({**dataset, 'profiles': profiles})
    return {'releases': releases, 'datasets': datasets,
        'methodology': [
            'Только основные полные записи, исходный ввод, seed42. Повторы, рабочие копии, история, обрезки, части потока и внешняя подготовка текста исключены.',
            'Медиана RTF = медиана отношений время синтеза / длительность WAV. Один замер на фразу в каждом профиле. Смешивания разных голосов, движков, потоков и шагов внутри профиля нет.',
            'Профиль участвует в рейтинге только при наличии всех фраз выбранного набора. По умолчанию показан самый быстрый из таких измеренных профилей модели; его можно заменить вручную.',
            'Первый запрос не вырезан: возможны прогрев/кодирование образца внутри синтеза. Загрузка модели и полный запуск процесса не подмешиваются; MOSS включает сохранение WAV, что указано в таблице.',
            'Сравнение разных backend/точностей/голосов и исторических условий описательное. Два общих текста не измеряют всю производительность модели. Потеря слов Silero отмечена отдельно.',
            'Коэффициент Спирмена связывает дату с RTF выбранных профилей. Равные даты получают средние ранги; Qwen0.6B/1.7B — один релиз. Малый набор и зависимые точки не доказывают причинность или общий тренд рынка.'
        ]}
