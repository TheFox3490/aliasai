"""Run the frozen text suite against installed, local normalizers."""

import argparse
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import platform
import re
from statistics import median
from time import perf_counter_ns

from ru_normalizr import NormalizeOptions, Normalizer
from rutextnorm import flag_uncertain, normalize_russian

from guarded import prepare_spans


HERE = Path(__file__).resolve().parent
REPEATS = 10


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    cases_file = HERE / 'cases.json'
    followup_file = HERE / 'followup-cases.json'
    cases = [case for path in (cases_file, followup_file) for case in json.loads(path.read_text(encoding='utf-8'))['cases']]
    ipa = Normalizer(NormalizeOptions(mode='tts')).normalize
    normalizers = {
        'rutextnorm': normalize_russian,
        'ru-tts-ipa': ipa,
        'ru-tts-dictionary': Normalizer(NormalizeOptions(mode='tts', latinization_backend='dictionary')).normalize,
        'ru-safe': Normalizer(NormalizeOptions(mode='safe')).normalize,
        'ru-tts-ipa-guarded': lambda text: ipa(prepare_spans(text)),
    }
    results = []
    timings = {}
    for profile, normalize in normalizers.items():
        outputs = {case['id']: normalize(case['text']) for case in cases}
        elapsed_ms = []
        for _ in range(REPEATS):
            for case in cases:
                start = perf_counter_ns()
                output = normalize(case['text'])
                elapsed_ms.append((perf_counter_ns() - start) / 1e6)
                if output != outputs[case['id']]:
                    raise ValueError(f'Unstable result for {profile}/{case["id"]}')
        timings[profile] = {
            'calls': len(elapsed_ms),
            'medianMs': median(elapsed_ms),
            'p95Ms': sorted(elapsed_ms)[(95 * len(elapsed_ms) + 99) // 100 - 1],
        }
        for case in cases:
            output = outputs[case['id']]
            results.append({
                'caseId': case['id'], 'profile': profile, 'output': output,
                'digitsRemain': any(char.isdecimal() for char in output),
                'latinRemains': bool(re.search(r'[A-Za-z]', output)),
                'uncertainSpans': flag_uncertain(case['text']) if profile == 'rutextnorm' else None,
            })
    report = {
        'versions': {name: version(name) for name in ('rutextnorm', 'ru-normalizr')},
        'python': platform.python_version(), 'platform': platform.platform(),
        'casesSha256': digest(cases_file), 'followupSha256': digest(followup_file), 'lockSha256': digest(HERE / 'uv.lock'),
        'timingProtocol': 'One warm-up pass, then ten repeats of the complete phrase set per profile in-process. Imports, setup and flag_uncertain are excluded.',
        'cases': cases, 'timings': timings, 'results': results,
    }
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
