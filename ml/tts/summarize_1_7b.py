"""Verify official 1.7B samples and render a comparison with unchanged 0.6B/Omni WAVs."""
import hashlib
import html
import json
from pathlib import Path
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-1.7b-20261103'
REPORT = ROOT / 'docs/research/2026-11-03-qwen-tts-1.7b'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def verify_wav(row):
    path = ROOT / row['wav']['path']
    assert sha(path) == row['wav']['sha256'], path
    with wave.open(str(path), 'rb') as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, 24000)
        assert abs(audio.getnframes() / 24000 - row['wav']['durationSeconds']) < .001


def main():
    config_path = ROOT / 'ml/tts/benchmark-1.7b-cases.json'
    config = load(config_path)
    lock = load(ROOT / 'ml/tts/model-1.7b-lock.json')
    assert lock['repository'] == config['repository']
    for name, entry in lock['files'].items():
        assert sha(ROOT / '.models/qwen3-tts-1.7b-customvoice' / name) == entry['sha256'], name
    results = []
    for case in config['cases']:
        source = load(ROOT / case['source'])
        assert case['text'] == next(row['text'] for row in source['cases'] if row['id'] == case['id'])
        for seed in case['seeds']:
            original = load(FOLDER / f'python-1.7b-{case["id"]}-s{seed}.json')
            assert original['valid'] and original['case'] == case and original['seed'] == seed
            assert original['configSha256'] == sha(config_path)
            assert original['textUtf8Sha256'] == hashlib.sha256(case['text'].encode('utf-8')).hexdigest()
            assert sha(FOLDER / (original['id'] + '.txt')) == original['textUtf8Sha256']
            env = original['environment']
            assert (env['voice'], env['language'], env['threads'], env['seed']) == ('aiden', 'Russian', 8, seed)
            assert (env['device'], env['dtype'], env['attention']) == ('cpu', 'float32', 'sdpa')
            assert env['maxNewTokens'] == 1024 and env['nonStreamingMode']
            assert original['environment']['finishReason'] == 'eos'
            assert original['environment']['repository'] == lock['repository']
            assert original['environment']['modelLockSha256'] == sha(ROOT / 'ml/tts/model-1.7b-lock.json')
            verify_wav(original)
            seconds = original['timing']['synthesisMs'] / 1000
            duration = original['wav']['durationSeconds']
            results.append({'id': original['id'], 'engine': 'python-1.7b', 'case': case['id'],
                            'text': case['text'], 'voice': original['voice'], 'seed': seed,
                            'synthesisSeconds': seconds, 'durationSeconds': duration,
                            'realTimeFactor': seconds / duration, 'wav': original['wav'],
                            'sourceMetadata': original})
    asr = load(FOLDER / 'asr-results.json')
    for kind in ('gigaam', 'whisper'):
        assert {row['id'] for row in asr[kind]} == {row['id'] for row in results}
        for row in asr[kind]:
            assert row['sha256'] == next(item['wav']['sha256'] for item in results if item['id'] == row['id'])
    old = load(ROOT / 'docs/research/2026-11-02-qwen-tts-performance.json')
    numbers = load(ROOT / 'docs/research/2026-11-03-qwen-tts-number-probes.json')
    baselines = [row for row in old['results'] if row['engine'] == 'python' and row['case'] in ('short', 'iphone')]
    baselines += [row for row in numbers['results'] if row['engine'] == 'python']
    assert len(baselines) == 4
    omni_folder = ROOT / 'audio-examples/omnivoice-cpu'
    omni = [load(omni_folder / (identifier + '.json')) for identifier in (
        'native-f16-fa-bench-n32-short', 'native-f16-fa-bench-n32-iphone',
        'native-f16-fa-listening-n32-hardware', 'native-f16-fa-listening-n8-numbers')]
    for row in baselines + omni:
        verify_wav(row)
    for case in config['cases']:
        assert case['text'] == next(row['text'] for row in baselines if row['case'] == case['id'])
        assert case['text'] == next(row['text'] for row in omni if row['case']['id'] == case['id'])
    previous = load(FOLDER / 'preservation.json')
    for name, digest in previous['sha256'].items():
        assert sha(ROOT / name) == digest, name
    notes = (
        'Official 1.7B CustomVoice, same installed qwen-tts0.1.1/PyTorch2.10CPU environment as 0.6B. '
        'CPU FP32/SDPA, Aiden/Russian/eight threads, default checkpoint sampling, max_new_tokens1024, '
        'no instruct/normalization. Hardware/numbers seeds42 and43; short/iPhone seed42. '
        'Every completed attempt is retained. Same seed does not imply identical samples across model sizes. '
        'Synthesis includes generation and decoding, excludes model loading. Cold/warm total saved separately; '
        'no streaming TTFA. Historical baselines were recorded at other times; desktop load/power/temperature '
        'were not controlled, so ratios are descriptive, not guaranteed speed differences. '
        'GigaAM/Whisper run only after all TTS. ASR diagnoses words, not accent/intonation/fractional grammar. '
        'User previously preferred Omni over both 0.6B paths on RTX and numbers. '
        'No 1.7B C++/GGUF/Vulkan measurement or app integration in this experiment.')
    assert load(ROOT / '.models/qwen3-tts-1.7b-customvoice/generation_config.json') == load(ROOT / '.models/qwen3-tts-0.6b-customvoice/generation_config.json')
    data = {'date': '2026-11-03', 'modelLock': lock, 'config': config, 'configSha256': sha(config_path),
            'results': results, 'asr': asr, 'methodology': notes,
            'previousFilesVerified': len(previous['sha256']),
            'python06References': baselines,
            'omniReferences': [{'id': row['id'], 'text': row['text'], 'case': row['case']['id'],
                                'steps': row['parameters']['steps'], 'synthesisSeconds': row['synthesisSeconds'],
                                'wav': row['wav']} for row in omni]}
    data['checkpointSamplingConfigsEqual'] = True
    findings = [
        'RTX seed42: both ASR produce 370/470 instead of3070/4070. Seed43: Whisper restores both numbers, GigaAM is less clear. No reliable fix across these two attempts.',
        'Numbers seed42: both ASR report314 seconds (GigaAM explicitly триста четырнадцать). Seed43: три четырнадцать /3-14. Correct decimal reading/inflection is not established. Both seeds recover12 without the apparent extra fragment in the earlier0.6B Python sample.',
        'Short compass text is recovered by both ASR. iPhone/GitHub/TypeScript is normalized correctly by Whisper, while GigaAM has phonetic differences; English pronunciation still requires user listening.',
        'Six synthesis calls take29.71-128.27s for3.52-11.52s audio, RTF8.40-13.47. Hard phrases: RTX75.79-128.27s, numbers91.42-96.75s. Historical short/iPhone timings are lower here than the old0.6B calls; this uncontrolled series does not establish a general speed ordering.',
        'Assistant conclusion from transcripts: increasing to1.7B did not reliably resolve the observed number problems in this small raw-text probe. This is not a human listening verdict or a model-wide failure-rate estimate.'
    ]
    data['assessment'] = {'source': 'Assistant reading both saved ASR outputs; no human listening by agent', 'findings': findings}
    Path(str(REPORT) + '.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# Qwen3-TTS 1.7B: проверка против 0.6B и OmniVoice', '',
             'Официальный Python FP32 CPU. Исходные тексты без развёртывания чисел, Aiden/Russian/8потоков. '
             'RTX/числа: seed42 и43; компас/iPhone: seed42. Это6 новых WAV, а не отобранные лучшие попытки.', '',
             '| Образец | Аудио,с | Синтез,с | RTF | 0.6B Python,с (seed42) |', '|---|---:|---:|---:|---:|']
    for row in results:
        baseline = next(item for item in baselines if item['case'] == row['case'])
        lines.append(f'| {row["id"]} | {row["durationSeconds"]:.2f} | {row["synthesisSeconds"]:.2f} | {row["realTimeFactor"]:.2f} | {baseline["synthesisSeconds"]:.2f} |')
    lines += ['', 'RTF меньше1 — быстрее воспроизведения. Сравнение времени с историческими измерениями описательное: фон/температура/питание не фиксировались. Загрузка модели и первый полный вызов отдельно сохранены в JSON.', '',
              'Все6 WAV завершились EOS, SHA/PCM16mono24kHz/точные исходные тексты проверены. '
              'Модель и пакеты закреплены ревизиями/хешами. Старые файлы проверены по SHA: ' + str(len(previous['sha256'])) + '.', '',
              'Плеер: `audio-examples/qwen3-tts-1.7b-20261103/index.html`. В каждой секции старые0.6B Python и OmniVoice, а также новые1.7B. '
              'Omni для RTX32шага, для чисел8шагов — иных исходных числовых образцов в этой серии нет. '
              'Различаются модель/голосовой путь/движок; сравниваем фактическое звучание, не приписываем всю разницу одному размеру.', '',
              'Пользователь после прошлых проб предпочёл OmniVoice обеим реализациям Qwen0.6B на RTX/дробях. '
              'Оценку1.7B пользователь ещё не давал. Приложение/озвучка диалога не изменены. '
              'Управление интонацией1.7B здесь намеренно не использовано, чтобы не смешивать смену размера с новым instruct.', '',
              '## Наблюдения по ASR', '',
              'RTX seed42 обе ASR передают как370/470 вместо3070/4070. Seed43 Whisper восстанавливает правильно, GigaAM даёт менее ясное произношение в тексте. Устойчивого исправления по двум попыткам нет.', '',
              'Дробь seed42 обе ASR передают как314секунд, GigaAM явно пишет «триста четырнадцать». Seed43 — «три четырнадцать»/«3-14»: правильное чтение/склонение дроби не подтверждено. При этом12реплик обе попытки восстанавливают без лишнего фрагмента прежнего0.6B Python.', '',
              'Компас восстановлен обеими ASR. Whisper восстанавливает iPhone/GitHub/TypeScript, GigaAM передаёт их с фонетическими отличиями. Агент не оценивал произношение/тембр на слух.', '',
              'На этом небольшом наборе увеличение до1.7B не дало надёжного исправления чисел без подготовки текста. Решение о качестве — после пользовательского прослушивания всех попыток, без отбрасывания плохих.', '',
              '## Диагностика слов', '', 'GigaAM CTC INT8 и независимый Whisper smallINT8 beam5, полные WAV без текстовых подсказок. '
              'Это не человеческая оценка естественности/ударений/грамматики дробей.']
    for row in results:
        lines += ['', '### ' + row['id'], '', row['text'], '']
        for kind in ('gigaam', 'whisper'):
            lines.append(kind + ': ' + next(item['recognizedText'] for item in asr[kind] if item['id'] == row['id']) + '\n')
    lines += ['', '## Повторение', '', 'См. `ml/tts/README.md`, раздел1.7B. '
              'Веса: https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice . '
              'Методика: ' + notes]
    Path(str(REPORT) + '.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    transcripts = {kind: {row['id']: row['recognizedText'] for row in asr[kind]} for kind in ('gigaam', 'whisper')}
    for row in old['asr']['results']:
        baseline = next((item for item in baselines if item['id'] == row['id']), None)
        if baseline:
            assert row['sha256'] == baseline['wav']['sha256']
            transcripts['whisper'][row['id']] = row['recognizedText']
    previous_asr = load(ROOT / 'audio-examples/qwen3-tts-number-probes-20261103/asr-results.json')
    for kind in ('gigaam', 'whisper'):
        transcripts[kind].update({row['id']: row['recognizedText'] for row in previous_asr[kind]})
    for name, kind in (('asr-results.json', 'gigaam'), ('whisper-diagnostics.json', 'whisper')):
        transcripts[kind].update({row['id']: row['recognizedText'] for row in load(omni_folder / name)['results']})

    def card(row, label):
        href = '../' + (ROOT / row['wav']['path']).relative_to(ROOT / 'audio-examples').as_posix()
        result = '<article><h3>' + html.escape(label) + '</h3><audio controls preload="metadata" src="' + html.escape(href) + '"></audio>'
        result += f'<small>Аудио {row["wav"]["durationSeconds"]:.2f}с · синтез {row["synthesisSeconds"]:.2f}с</small>'
        for kind in ('gigaam', 'whisper'):
            if row['id'] in transcripts[kind]:
                result += '<details><summary>' + kind + '</summary><p>' + html.escape(transcripts[kind][row['id']]) + '</p></details>'
        return result + '</article>'
    titles = {'hardware': 'RTX и гигабайты', 'numbers': 'Числа и дроби', 'short': 'Обычная русская реплика', 'iphone': 'iPhone, GitHub и TypeScript'}
    sections = []
    for case in config['cases']:
        cards = ''.join(card(row, 'Qwen1.7B · Python FP32 · Aiden · seed' + str(row['seed'])) for row in results if row['case'] == case['id'])
        cards += card(next(row for row in baselines if row['case'] == case['id']), 'Qwen0.6B · прежний Python FP32 · Aiden · seed42')
        ref = next(row for row in omni if row['case']['id'] == case['id'])
        cards += card(ref, 'OmniVoice · прежний Vulkan · ' + str(ref['parameters']['steps']) + ' шагов')
        sections.append('<section id="' + case['id'] + '"><h2>' + titles[case['id']] + '</h2><p>' + html.escape(case['text']) + '</p><div class="grid">' + cards + '</div></section>')
    page = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Qwen1.7B против0.6B и OmniVoice</title>'
    page += '<style>body{font:16px/1.5 system-ui;max-width:1180px;margin:32px auto;padding:0 24px;background:#f5f7f9;color:#24313d}section{background:white;padding:24px;border-radius:16px;margin:24px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:24px}audio{width:100%}h3{font-size:17px}small{color:#56616c}.note{background:#fff0ca;padding:14px;border-radius:8px}details{margin-top:12px}</style>'
    page += '<h1>Qwen3-TTS1.7B · сравнение</h1><p>Шесть новых записей: исходные RTX и числа с двумя seed, компас и английские названия с одним. Без подготовки текста и instruct. Рядом прежние0.6B Python и OmniVoice.</p><p class="note">ASR под спойлерами помогает проверить слова. Она не подтверждает правильное произношение дроби, акцент или естественность. Все попытки сохранены. Время исторических записей измерялось при другом фоне ноутбука.</p><p><a href="../omnivoice-cpu/index.html">Полное прежнее сравнение OmniVoice/Qwen0.6B</a></p>'
    page += ''.join(sections) + '<script>document.querySelectorAll("audio").forEach(a=>a.addEventListener("play",()=>document.querySelectorAll("audio").forEach(b=>{if(a!==b)b.pause()})))</script></html>'
    (FOLDER / 'index.html').write_text(page, encoding='utf-8')
    (FOLDER / 'README.md').write_text('Откройте index.html: Qwen1.7B и сохранённые0.6B/OmniVoice на тех же исходных фразах.\nОтчёт docs/research/2026-11-03-qwen-tts-1.7b.md.\n', encoding='utf-8')
    print(json.dumps({'samples': len(results), 'audioPlayers': 14, 'asrChecks': 12, 'previousFilesVerified': len(previous['sha256'])}))


if __name__ == '__main__':
    main()
