"""Prepare ASR manifests and publish the local listening page and report."""

import argparse
from html import escape
import json
import os
from pathlib import Path
from statistics import median
from urllib.parse import quote

from listening import BASE, DEST, HERE, ROOT, STATE, load, save, sha


ENGINES = {'silero': 'Silero · Eugene', 'qwen': 'Qwen 0.6B · Aiden'}
ASR = {'gigaam': 'GigaAM', 'whisper': 'Whisper'}
LABELS = {
    'hardware': 'RTX 3070 и 4070', 'numbers': 'Год, проценты и дробь',
    'version-leading-zero': 'Версии 2.01 и 2.10', 'code-four': 'Код 0042',
    'iphone': 'iPhone, GitHub и TypeScript', 'connection': 'USB-C и Bluetooth',
    'short': 'Компас', 'docker': 'Игровая реплика про Docker',
}


def audio_id(digest):
    return 'ab-' + digest


def prepare_asr(rows):
    known = load(BASE / 'completion-asr/asr-results.json')
    lookup = {engine: {r['sha256']: r for r in known[engine]} for engine in ASR}
    for folder in ('silero-gemma-full', 'silero-deepseek-full'):
        source = load(BASE / folder / 'asr-results.json')
        assert source['modelLockSha256'] == known['modelLockSha256'] and source['options'] == known['options']
        for engine in ASR:
            lookup[engine].update({r['sha256']: r for r in source[engine]})
    seen = set()
    existing_file = DEST / 'asr-results.json'
    if existing_file.exists():
        existing = load(existing_file)
        assert existing['modelLockSha256'] == known['modelLockSha256'] and existing['options'] == known['options']
        for engine in ASR:
            lookup[engine].update({r['sha256']: r for r in existing[engine]})
    seed = {key: known[key] for key in ('note', 'modelLockSha256', 'options')}
    seed.update({engine: [] for engine in ASR})
    for row in rows:
        wav = row['wav']
        digest = wav['sha256']
        assert sha(ROOT / wav['path']) == digest
        if digest in seen:
            continue
        seen.add(digest)
        identifier = audio_id(digest)
        save(DEST / f'sample-{identifier}.json', {'id': identifier, 'valid': True, 'case': {'text': row['text']}, 'wav': wav})
        for engine in ASR:
            if digest in lookup[engine]:
                seed[engine].append({**lookup[engine][digest], 'id': identifier, 'sourceText': row['text']})
    save(existing_file, seed)
    print(f'{len(seen)} unique WAVs. Reused ASR: ' + ', '.join(f'{engine} {len(seed[engine])}' for engine in ASR))


def wav_url(row, folder):
    return quote(Path(os.path.relpath(ROOT / row['wav']['path'], folder)).as_posix())


def variant_name(row):
    return {
        'raw': 'Исходный текст',
        'prepared': 'Числа словами' if row['engine'] == 'qwen' else 'После подготовки',
        'full': 'Полная нормализация',
        'docker-control': 'Контроль с «Докер»',
    }[row['variant']]


def card(row, same_as):
    name = variant_name(row)
    duration = row['wav']['durationSeconds']
    suffix = ' · архивный замер' if row['historical'] else ''
    if row['coldSilero']:
        suffix += ' · с загрузкой Silero'
    if row['variant'] in ('prepared', 'full'):
        suffix += f' · подготовка текста {row["normalizationMs"]:.2f} мс'
    if same_as:
        suffix += ' · тот же WAV, что «' + same_as + '»'
    source = escape(wav_url(row, DEST), quote=True)
    spoken = escape(row['text'])
    transcripts = ''.join(f'<p><strong>{label}</strong> — {escape(row["recognition"][engine])}</p>' for engine, label in ASR.items())
    note = ('<p>В записи слышно протяжное начальное «о» с интонацией удивления. '
            'На нём зациклилась расшифровка Whisper.</p>' if row['variant'] == 'docker-control' else '')
    return (f'<article class="clip"><h3>{name}</h3><div class="meta">Аудио {duration:.2f} с · '
            f'готовый WAV {row["readySeconds"]:.2f} с{escape(suffix)}</div><audio controls preload="none" '
            f'aria-label="{name}" src="{source}"></audio><details><summary>Текст и расшифровки</summary>'
            f'<p><strong>Вход синтеза</strong> — {spoken}</p>{transcripts}{note}</details></article>')


def publish(data):
    asr = load(DEST / 'asr-results.json')
    rows = data['rows']
    unique = {row['wav']['sha256'] for row in rows}
    lookup = {}
    for engine in ASR:
        lookup[engine] = {r['sha256']: r for r in asr[engine]}
        assert unique <= set(lookup[engine]) and len(asr[engine]) == len(lookup[engine])
    by_pair = {}
    for row in rows:
        digest = row['wav']['sha256']
        assert sha(ROOT / row['wav']['path']) == digest
        row['recognition'] = {engine: lookup[engine][digest]['recognizedText'] for engine in ASR}
        by_pair.setdefault((row['caseId'], row['engine']), []).append(row)
    full = data.get('qwenFull', False)
    assert len(rows) == (41 if full else 32) and len(by_pair) == 16

    options = []
    sections = []
    cases = sorted(data['cases'], key=lambda case: case['id'] != 'docker') if full else data['cases']
    for index, case in enumerate(cases):
        case_id = case['id']
        options.append(f'<option value="{case_id}">{index + 1}. {LABELS[case_id]}</option>')
        hidden = ' hidden' if index else ''
        section = [f'<section data-case="{case_id}"{hidden}><h2>{LABELS[case_id]}</h2>', f'<p>{escape(case["text"])}</p>']
        for engine, title in ENGINES.items():
            pair = by_pair[case_id, engine]
            variants = ['raw', 'prepared']
            if full and engine == 'qwen':
                variants.append('full')
                if case_id == 'docker':
                    variants.append('docker-control')
            assert [row['variant'] for row in pair] == variants
            layout = 'pair three' if len(pair) == 3 else 'pair'
            section.append(f'<h2>{title}</h2><div class="{layout}">')
            seen = {}
            for row in pair:
                digest = row['wav']['sha256']
                section.append(card(row, seen.get(digest)))
                seen.setdefault(digest, variant_name(row))
            section.append('</div>')
        sections.append('\n'.join([*section, '</section>']))
    template = (HERE / 'listening-player.html').read_text(encoding='utf-8')
    policy = ('Для Qwen сравниваются исходный текст, подготовка чисел и полная подготовка с кириллицей.' if full
              else 'Silero получает кириллицу, Qwen сохраняет английские названия.')
    page = template.replace('{{OPTIONS}}', '\n'.join(options)).replace('{{SECTIONS}}', '\n'.join(sections)).replace('{{POLICY}}', policy)
    (DEST / 'index.html').write_text(page, encoding='utf-8')
    data['uniqueWavs'] = len(unique)
    data['asrModelLockSha256'] = asr['modelLockSha256']
    data['asrOptions'] = asr['options']
    data['readyMedianSeconds'] = {
        engine: {variant: median(r['readySeconds'] for r in rows if r['engine'] == engine and r['variant'] == variant)
                 for variant in ('raw', 'prepared')} for engine in ENGINES
    }
    if full:
        data['readyMedianSeconds']['qwen']['full'] = median(r['readySeconds'] for r in rows if r['variant'] == 'full')
    report = ROOT / ('docs/research/2026-11-04-qwen-full-normalization.json' if full
                     else 'docs/research/2026-11-04-offline-tts-listening.json')
    save(report, data)
    print(f'Published {len(rows)} comparison slots, {len(unique)} unique WAVs.')
    print(json.dumps(data['readyMedianSeconds']))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prepare-asr', action='store_true')
    parser.add_argument('--qwen-full', action='store_true')
    args = parser.parse_args()
    data = load(STATE / ('completed-qwen-full.json' if args.qwen_full else 'completed.json'))
    if args.prepare_asr:
        prepare_asr(data['rows'])
    else:
        publish(data)
