"""Export the four new Qwen WAVs for head-to-head OmniVoice listening."""
import hashlib
import json
from pathlib import Path
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/qwen3-tts-number-probes-20261103'
REPORT = ROOT / 'docs/research/2026-11-03-qwen-tts-number-probes'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    config = load(ROOT / 'ml/tts/number-probes.json')
    asr = load(FOLDER / 'asr-results.json')
    rows = []
    for engine in ('vulkan-all', 'python'):
        for case in config['cases']:
            original = load(FOLDER / (engine + '-' + case['id'] + '.json'))
            assert original['valid'] and original['case'] == case
            assert original['configSha256'] == sha(ROOT / 'ml/tts/number-probes.json')
            assert original['eos'] if engine == 'vulkan-all' else original['environment']['finishReason'] == 'eos'
            path = ROOT / original['wav']['path']
            assert sha(path) == original['wav']['sha256']
            with wave.open(str(path), 'rb') as reader:
                assert (reader.getnchannels(), reader.getsampwidth(), reader.getframerate()) == (1, 2, 24000)
                duration = reader.getnframes() / reader.getframerate()
            seconds = original['timing']['synthesisSeconds'] if engine == 'vulkan-all' else original['timing']['synthesisMs'] / 1000
            rows.append({'id': original['id'], 'engine': engine, 'case': case['id'], 'text': case['text'],
                         'voice': 'aiden', 'seed': 42, 'synthesisSeconds': seconds,
                         'durationSeconds': duration, 'realTimeFactor': seconds / duration,
                         'wav': {'path': path.relative_to(ROOT).as_posix(), 'sha256': sha(path), 'durationSeconds': duration},
                         'sourceMetadata': original})
    for kind in ('gigaam', 'whisper'):
        assert len(asr[kind]) == 4
        for item in asr[kind]:
            assert item['sha256'] == next(row for row in rows if row['id'] == item['id'])['wav']['sha256']
    preservation = load(FOLDER / 'preservation.json')
    for name, digest in preservation['sha256'].items():
        assert sha(ROOT / name) == digest, name
    data = {'date': '2026-11-03', 'model': 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice', 'config': config,
            'configSha256': sha(ROOT / 'ml/tts/number-probes.json'), 'results': rows, 'asr': asr,
            'previousFilesVerified': len(preservation['sha256']),
            'methodology': 'Exact original OmniVoice hardware/numbers texts, no number expansion/transliteration/LLM preparation. Aiden/Russian/seed42/eight CPU threads. Sequential native Vulkan-all Q8+F32 embeddings/F16 codec and official resident Python CPU FP32. EOS required for all four WAVs. Different RNG/precision/engines and uncontrolled desktop load; not a guarantee of general model superiority. ASR only word diagnostics; user listening decides accent/intonation/correct fraction reading.'}
    data['assessment'] = {
        'source': 'Assistant inspection of both ASR transcripts, not human listening',
        'findings': [
            'Both ASR flag native RTX4070 as 470/470-like. Official Python recovers both model numbers in Whisper (GigaAM uses spoken 30-70/40-70). Unit pronunciation still requires listening.',
            'Both native number transcripts contain a nonword between 3 and 14. Both Python number transcripts show an apparent extra fragment after 12. Python Whisper prints 3.14 but GigaAM does not recover its separator; this does not certify correct fractional grammar/pronunciation.',
            'Raw Qwen is not established as an error-free leader on these stress phrases. These four one-seed examples supplement previous shorter listening samples; no multi-seed failure rate was measured.'
        ]}
    REPORT.with_suffix('.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# Qwen: исходные RTX, целые числа и дробь3,14', '',
             'Дополнение к сравнению с OmniVoice по поручению пользователя. Две точные исходные фразы; по два Qwen-варианта, без подготовки текста.', '',
             '| Движок | Фраза | Аудио,с | Синтез,с | RTF |', '|---|---|---:|---:|---:|']
    for row in rows:
        lines.append(f'| {row["engine"]} | {row["case"]} | {row["durationSeconds"]:.2f} | {row["synthesisSeconds"]:.2f} | {row["realTimeFactor"]:.2f} |')
    lines += ['', 'Все четыре WAV завершились EOS; SHA/формат/полный исходный текст проверены. Aiden, Russian, seed42. Native — прежний исправленный Vulkan runtime и Q8/F32-embedding/F16 веса; Python — официальный FP32 CPU. Пути вычисления/случайные выборки различаются, это практическое сравнение образцов, не доказательство общего лидерства.', '',
              'Плеер дополнен прямо в `audio-examples/omnivoice-cpu/index.html`, секции «RTX и гигабайты» и «Числа и дроби». Новые WAV: `audio-examples/qwen3-tts-number-probes-20261103`.', '',
              'GigaAM и независимый Whisper распознали каждый полный WAV без текстовых подсказок. ASR не подтверждает правильное склонение/прочтение дробей или естественность; исходные строки/расшифровки сохранены в JSON и спойлерах плеера.', '',
              'Новые диагностические флаги: у Vulkan обе ASR передают RTX4070 как470/«четыреста семьдесят» и вставку между3 и14. У Python Whisper восстанавливает оба номера RTX, но обе ASR показывают лишний фрагмент после12. Дробь у Python Whisper выглядит как3,14, у GigaAM — нет: правильное произношение/склонение этим не подтверждено. Qwen не считаем безошибочным лидером на этих фразах.', '',
              'Уточнение пользователя по OmniVoice: исходная дробь3,14 тоже читается/склоняется неправильно. Развёртывание дополнительно вызывает запинку и слом интонации. Прежний вывод ассистента о достаточной корректности сырого примера был слишком сильным.', '',
              'Повторение: `ml/tts/run_number_probes.ps1`, затем корневым Python `ml/tts/check_number_probes.py`, TTS Python `ml/tts/summarize_number_probes.py` и `ml/omnivoice-tts/summarize.py`. Имеющиеся WAV не затираются. Старые файлы проверены по SHA: ' + str(len(preservation['sha256'])) + '.']
    lines += ['', '## Исходные фразы', ''] + [case['text'] + '\n' for case in config['cases']]
    lines += ['', '## Диагностика слов', '', 'Это вывод ASR, а не оценка тембра/интонации человеком.']
    for row in rows:
        lines += ['', '### ' + row['id'], '']
        for kind in ('gigaam', 'whisper'):
            text = next(item['recognizedText'] for item in asr[kind] if item['id'] == row['id'])
            lines.append(kind + ': ' + text + '\n')
    REPORT.with_suffix('.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    print(json.dumps({'samples': len(rows), 'asrChecks': 8, 'previousFilesVerified': len(preservation['sha256'])}))


if __name__ == '__main__':
    main()
