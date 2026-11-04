"""Build and synthesize the eight fixed raw/prepared TTS pairs per engine."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from time import perf_counter_ns

from ru_normalizr import NormalizeOptions, Normalizer

from guarded import prepare_spans


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BASE = ROOT / 'audio-examples'
DEST = BASE / 'offline-normalization'
SILERO = BASE / 'silero-tts-v5_6-ru'
STATE = ROOT / 'artifacts/offline-tts-listening'
BUILD = 'llama-qwen-tts-corrected-release-ggml'
CASE_IDS = ('hardware', 'numbers', 'version-leading-zero', 'code-four', 'iphone', 'connection', 'short', 'docker')


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def rel(path):
    return path.relative_to(ROOT).as_posix()


def check_audio(path, engine, text):
    record = load(path)
    assert record.get('text', record.get('case', {}).get('text')) == text, path
    assert record['seed'] == 42 and sha(ROOT / record['wav']['path']) == record['wav']['sha256'], path
    if engine == 'silero':
        assert record['status'] == 'ok' and (record['speaker'], record['sampleRate'], record['threads']) == ('eugene', 48000, 4), path
        assert record['modelLockSha256'] == sha(ROOT / 'ml/silero-tts/model-lock.json'), path
        assert record['environment']['runtimeLockSha256'] == sha(ROOT / 'ml/silero-tts/uv.lock'), path
    else:
        assert record['valid'] and record['eos'] and record['engine'] == 'vulkan-all' and record['voice'] == 'aiden', path
        build = load(ROOT / '.runtime' / BUILD / 'build-result.json')
        assert record['build']['binarySha256'] == build['binarySha256'] and record['build']['dlls'] == build['dlls'], path
        expected = load(BASE / 'qwen3-tts-number-probes-20261103/vulkan-all-hardware.json')
        assert all(record[key] == expected[key] for key in ('modelSha256', 'mmprojSha256')), path
        options = record['command'][1:]
        reference = expected['command'][1:]
        for option in ('-p', '--output'):
            options[options.index(option) + 1] = None
            reference[reference.index(option) + 1] = None
        assert options == reference, path
    return record


def run(command, label):
    print('START ' + label, flush=True)
    with (STATE / (label + '.log')).open('wb') as stream:
        completed = subprocess.run(command, cwd=ROOT, stdout=stream, stderr=subprocess.STDOUT,
                                   creationflags=subprocess.CREATE_NO_WINDOW)
    if completed.returncode:
        raise RuntimeError(f'{label} failed. See {rel(STATE / (label + ".log"))}')
    print('DONE ' + label, flush=True)


def render_qwen(jobs, cases_file):
    config = load(ROOT / 'ml/tts/number-probes.json')
    save(cases_file, {**config, 'cases': jobs})
    for job in jobs:
        identifier = 'qwen-' + job['id']
        record_path = DEST / (identifier + '.json')
        if record_path.exists():
            check_audio(record_path, 'qwen', job['text'])
            continue
        run(['ml/tts/.venv/Scripts/python.exe', 'ml/tts/benchmark_native.py', '--engine', 'vulkan-all',
             '--build', BUILD, '--debug-logs', '--cases-file', rel(cases_file), '--case', job['id'],
             '--id', identifier, '--output-dir', rel(DEST)], identifier)


def add_qwen_full():
    data = load(STATE / 'completed.json')
    source = {(row['caseId'], row['engine'], row['variant']): row for row in data['rows']}
    assert len(source) == 32
    jobs = []
    added = []
    cases = sorted(data['cases'], key=lambda case: case['id'] != 'docker')
    for case in cases:
        case_id = case['id']
        full = source[case_id, 'silero', 'prepared']
        variants = {'full': full['text']}
        if case_id == 'docker':
            assert full['text'].count('дакэр') == 1
            variants['docker-control'] = full['text'].replace('дакэр', 'Докер')
        for variant, text in variants.items():
            assert not re.search(r'[A-Za-z\d]', text), case_id
            previous = next((source[case_id, 'qwen', mode] for mode in ('prepared', 'raw')
                             if source[case_id, 'qwen', mode]['text'] == text), None)
            job_id = f'{case_id}-{variant}'
            record = previous['record'] if previous else rel(DEST / f'qwen-{job_id}.json')
            if previous is None:
                jobs.append({'id': job_id, 'text': text, 'rawText': case['text']})
            added.append({'caseId': case_id, 'engine': 'qwen', 'variant': variant, 'text': text,
                          'record': record, 'historical': previous is not None,
                          'normalizationMs': full['normalizationMs'] if variant == 'full' else None})
    render_qwen(jobs, STATE / 'qwen-full-cases.json')
    for row in added:
        audio = check_audio(ROOT / row['record'], 'qwen', row['text'])
        row.update(wav=audio['wav'], synthesisSeconds=audio['timing']['synthesisSeconds'],
                   readySeconds=audio['wallSeconds'], coldSilero=None)
    data['rows'].extend(added)
    data['qwenFull'] = True
    save(STATE / 'completed-qwen-full.json', data)
    print(f'DONE {len(added)} additional positions, {len(jobs)} new recordings.', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qwen-full', action='store_true', help='Extend the completed comparison with Cyrillic Qwen')
    args = parser.parse_args()
    if args.qwen_full:
        add_qwen_full()
        return
    STATE.mkdir(parents=True, exist_ok=True)
    DEST.mkdir(parents=True, exist_ok=True)
    cases = {c['id']: c for path in ('cases.json', 'followup-cases.json') for c in load(HERE / path)['cases']}
    canonical = load(ROOT / 'ml/tts-gallery/cohorts.json')['profiles']
    qwen_existing = next(p['records'] for p in canonical if p['id'] == 'qwen06-vulkan-all')
    normalizers = {'silero': Normalizer(NormalizeOptions(mode='tts')).normalize,
                   'qwen': Normalizer(NormalizeOptions(mode='safe')).normalize}
    # Warm the installed libraries before measuring text preparation.
    for engine, normalize in normalizers.items():
        for case_id in CASE_IDS:
            normalize(prepare_spans(cases[case_id]['text'], replace_names=engine == 'silero'))
    plan = []
    jobs = {'silero': [], 'qwen': []}
    for case_id in CASE_IDS:
        case = cases[case_id]
        raw = case['text']
        for engine, normalize in normalizers.items():
            start = perf_counter_ns()
            prepared = normalize(prepare_spans(raw, replace_names=engine == 'silero'))
            ms = (perf_counter_ns() - start) / 1e6
            assert not any(char.isdecimal() for char in prepared), case_id
            latin = re.compile(r'[A-Za-z]+(?:-[A-Za-z]+)*')
            if engine == 'silero':
                assert not latin.search(prepared), case_id
            else:
                assert latin.findall(raw) == latin.findall(prepared), case_id
            if engine == 'silero':
                existing = SILERO / f'bench-eugene-48k-t4-{case_id}.json'
            else:
                old_wav = qwen_existing.get(case_id)
                existing = (BASE / old_wav).with_suffix('.json') if old_wav else None
            for variant, text in (('raw', raw), ('prepared', prepared)):
                job_id = f'{case_id}-{variant}'
                filename = (SILERO / f'rules-ab-eugene-48k-t4-{job_id}.json' if engine == 'silero'
                            else DEST / f'qwen-{job_id}.json')
                reused = existing is not None and existing.is_file() and text == raw
                if reused:
                    filename = existing
                    check_audio(filename, engine, text)
                else:
                    jobs[engine].append({'id': job_id, 'text': text, 'rawText': raw})
                plan.append({'caseId': case_id, 'engine': engine, 'variant': variant, 'text': text,
                             'record': rel(filename), 'historical': reused,
                             'normalizationMs': ms if variant == 'prepared' else 0})
    save(STATE / 'plan.json', {'cases': [cases[case_id] for case_id in CASE_IDS], 'rows': plan})
    silero_file = STATE / 'silero-cases.json'
    save(silero_file, {'cases': jobs['silero']})
    run(['ml/silero-tts/.venv/Scripts/python.exe', 'ml/silero-tts/benchmark.py', '--group', 'rules-ab',
         '--cases-file', rel(silero_file), '--speaker', 'eugene', '--sample-rate', '48000', '--threads', '4'], 'silero')
    render_qwen(jobs['qwen'], STATE / 'qwen-cases.json')
    for row in plan:
        audio = check_audio(ROOT / row['record'], row['engine'], row['text'])
        row['wav'] = audio['wav']
        row['synthesisSeconds'] = audio['synthesisSeconds'] if row['engine'] == 'silero' else audio['timing']['synthesisSeconds']
        row['readySeconds'] = audio['readyToWavSeconds'] if row['engine'] == 'silero' else audio['wallSeconds']
        row['coldSilero'] = audio.get('coldModel') if row['engine'] == 'silero' else None
    save(STATE / 'completed.json', {'cases': [cases[case_id] for case_id in CASE_IDS], 'rows': plan})
    print(f'DONE {len(plan)} comparison slots, {sum(not row["historical"] for row in plan)} newly requested.', flush=True)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
