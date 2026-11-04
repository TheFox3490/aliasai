"""Verify the OmniVoice experiment and build a local listening report."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/omnivoice-cpu'
REPORT = ROOT / 'docs/research/2026-11-03-omnivoice-local-tts'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def wav_info(path):
    with wave.open(str(path), 'rb') as reader:
        assert (reader.getnchannels(), reader.getsampwidth(), reader.getframerate()) == (1, 2, 24000)
        return {'samples': reader.getnframes(), 'durationSeconds': reader.getnframes() / 24000,
                'sampleRate': 24000, 'sha256': sha(path), 'path': path.relative_to(ROOT).as_posix()}


def main():
    expected = ['bench-t4-n32-short']
    expected += ['native-f16-fa-bench-n32-' + case for case in ('short', 'iphone')]
    expected += ['native-f16-fa-listening-n8-' + case for case in ('thermopaste', 'numbers', 'hardware')]
    expected += ['native-f16-fa-listening-n32-' + case for case in ('thermopaste', 'hardware')]
    expected += ['native-f16-fa-normalized-n8-' + case for case in ('numbers', 'hardware')]
    expected += ['native-f16-fa-auto-n8-thermopaste']
    expected += ['native-f16-fa-fast-n16-' + case for case in ('short', 'iphone')]
    rows = []
    for identifier in expected:
        row = load(FOLDER / (identifier + '.json'))
        assert row['status'] == 'ok', identifier
        info = wav_info(ROOT / row['wav']['path'])
        assert info['sha256'] == row['wav']['sha256'] and info['samples'] == row['wav']['samples']
        for call in row['iterativeCalls']:
            assert call.get('observedDecodeSteps', call.get('forwardSteps')) == call['scheduledSteps']
            assert not any(call.get('remainingMasks', []))
        if row.get('engine') == 'audio.cpp-vulkan':
            batch_log = ROOT / row['batch']['log']
            assert sha(batch_log) == row['batch']['logSha256']
            log_text = batch_log.read_text(encoding='utf-8', errors='replace')
            assert 'omnivoice.generator.weights.buffer_name Vulkan0' in log_text
            assert 'omnivoice.audio_tokenizer.weights.buffer_name Vulkan0' in log_text
            assert 'omnivoice.perf_mode flash_attention' in log_text
            assert abs(row['nativeMetrics']['session.wall_ms'] / 1000 - row['synthesisSeconds']) < 0.5
        if row['group'] != 'normalized':
            assert row.get('effectiveText', row['text']) == row['text']
        rows.append(row)
    asr = load(FOLDER / 'asr-results.json')
    whisper = load(FOLDER / 'whisper-diagnostics.json')
    recognized = {row['id']: row['recognizedText'] for row in asr['results']}
    independent = {row['id']: row['recognizedText'] for row in whisper['results']}
    assert set(expected) <= recognized.keys() and len(independent) == 7
    for check in asr['results'] + whisper['results']:
        if check['id'] in expected:
            assert check['sha256'] == next(row for row in rows if row['id'] == check['id'])['wav']['sha256']
    probes = []
    for profile, stem in (('F32, attention default', 'omnivoice-vulkan-probe'), ('F16 + Flash Attention', 'omnivoice-vulkan-f16-fa-probe')):
        source = ROOT / 'artifacts' / (stem + '.wav')
        target = FOLDER / (stem + '.wav')
        if target.exists():
            assert sha(target) == sha(source)
        else:
            shutil.copyfile(source, target)
        text = (ROOT / 'artifacts' / (stem + '.log')).read_text(encoding='utf-8', errors='replace')
        metrics = {key: float(value) for key, value in re.findall(r'(?m)^(metrics\.[\w.]+)=([-+\d.eE]+)$', text)}
        session = [float(value) / 1000 for value in re.findall(r'\[TIMING[^\]]*\] session.wall_ms ([\d.eE+-]+)', text)]
        probes.append({'profile': profile, 'wav': wav_info(target), 'cliMetrics': metrics,
                       'synthesisSeconds': session[-1], 'logSha256': sha(ROOT / 'artifacts' / (stem + '.log')),
                       'note': 'Exploratory standalone process, not a resident batch request. F32 probe overlapped source checkout I/O.'})
    previous = load(FOLDER / 'preservation.json')
    for name, digest in previous['sha256'].items():
        assert sha(ROOT / name) == digest, name
    qwen_path = ROOT / 'docs/research/2026-11-02-qwen-tts-performance.json'
    qwen = load(qwen_path)
    qwen_rows = [row for row in qwen['results'] if row['engine'] == 'vulkan-all' and row['case'] in ('short', 'iphone')]
    for row in qwen_rows:
        assert sha(ROOT / row['wav']['path']) == row['wav']['sha256']
    qwen_numbers_path = ROOT / 'docs/research/2026-11-03-qwen-tts-number-probes.json'
    qwen_numbers = load(qwen_numbers_path) if qwen_numbers_path.exists() else None
    number_rows = qwen_numbers['results'] if qwen_numbers else []
    for row in number_rows:
        assert sha(ROOT / row['wav']['path']) == row['wav']['sha256']
        original = next(item for item in rows if item['case']['id'] == row['case'] and item['group'] != 'normalized')
        assert row['text'] == original['text']
    if qwen_numbers:
        for key, values in (('gigaam', recognized), ('whisper', independent)):
            for item in qwen_numbers['asr'][key]:
                assert item['sha256'] == next(row for row in number_rows if row['id'] == item['id'])['wav']['sha256']
                assert item['id'] not in values
                values[item['id']] = item['recognizedText']
    qwen17_path = ROOT / 'docs/research/2026-11-03-qwen-tts-1.7b.json'
    qwen17 = load(qwen17_path) if qwen17_path.exists() else None
    qwen17_rows = qwen17['results'] if qwen17 else []
    for row in qwen17_rows:
        assert sha(ROOT / row['wav']['path']) == row['wav']['sha256']
        assert row['text'] == next(item['text'] for item in rows if item['case']['id'] == row['case'] and item['group'] != 'normalized')
    if qwen17:
        for item in qwen['asr']['results']:
            reference = next((row for row in qwen['results'] if row['id'] == item['id'] and row['engine'] == 'python' and row['case'] in ('short', 'iphone')), None)
            if reference:
                assert item['sha256'] == reference['wav']['sha256']
                independent[item['id']] = item['recognizedText']
        for key, values in (('gigaam', recognized), ('whisper', independent)):
            for item in qwen17['asr'][key]:
                assert item['sha256'] == next(row for row in qwen17_rows if row['id'] == item['id'])['wav']['sha256']
                assert item['id'] not in values
                values[item['id']] = item['recognizedText']
    method = [
        'Official Python CPU FP32/SDPA was checked on one short utterance. It was too slow for a full matrix, so additional samples use portable audio.cpp v0.9.3 on Intel Iris Xe Vulkan, F16 generator storage and opt-in Flash Attention. The codec keeps native precision. Original SafeTensors files are shared and unchanged.',
        'Python and C++ RNG/arithmetic/preprocessing differ; equal seed does not imply identical speech across engines. The reference is a previous SYNTHETIC Russian Qwen Aiden clip, not a human recording. Auto mode has no reference and is a separately labelled probe.',
        'Auto mode uses a shorter unconditioned input and a different estimated duration/voice. Its faster single timing is not a controlled measurement of reference overhead or proof of stable speaker identity across a dialogue.',
        '32 is the default diffusion step count. Reduced 16/8-step results are explicit speed/quality experiments. These complete a fixed estimated audio duration, not EOS-terminated text generation. Step completion is verified but does not prove word completeness.',
        'Primary texts are unmodified. The separately labelled normalized variants apply the pinned official Python normalize_text function with num2words ru BEFORE the native call. This is not an LLM call or a pronunciation dictionary. It replaces digit sequences; punctuation, units, grammatical agreement and model-name semantics are not fully handled.',
        'Upstream default reference/output processing remains enabled (silence cleanup, RMS adjustment, fades and edge padding). No additional pitch/tempo/volume processing is applied by this experiment.',
        'Python synthesis timing includes first reference encoding and internal audio decoding/postprocessing; native resident request time includes preparation/inference/decoding/postprocessing, excludes model load and CLI WAV save. Batch total includes load. Short standalone native probes have separate load-inclusive CLI metrics.',
        'Internal first decoded audio was observed in the Python control only; native streaming TTFA and speaker-device latency were not measured. Neither path exposes model-native incremental audio in this experiment; audio.cpp offers text-chunk pseudo-streaming, not tested here.',
        'Ordinary balanced-power desktop, no fixed frequency/temperature/background workload controls. Bit-identical native short WAV had very different standalone/batch latency. Do not infer stable acceleration factors or a guaranteed worst-case delay from these single passes.',
        'GigaAM/Whisper never run concurrently with TTS timings. Initial smoke word checks were performed between completed batches; the final pass follows all generation. No source-text hints. ASR cannot assess naturalness, voice identity, stress or exact English pronunciation. Human listening by the user remains necessary.',
    ]
    data = {'date': '2026-11-03', 'modelLock': load(ROOT / 'ml/omnivoice-tts/model-lock.json'),
            'nativeLock': load(ROOT / 'ml/omnivoice-tts/native-lock.json'),
            'nativeSourceCommit': '41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48',
            'runtimeLockSha256': sha(ROOT / 'ml/omnivoice-tts/uv.lock'),
            'machine': load(ROOT / 'artifacts/omnivoice-machine.json'), 'methodology': method,
            'results': rows, 'probes': probes, 'asr': asr, 'whisperDiagnostics': whisper,
            'previousFilesVerified': len(previous['sha256']),
            'qwenReference': {'path': qwen_path.relative_to(ROOT).as_posix(), 'sha256': sha(qwen_path), 'results': qwen_rows}}
    if qwen_numbers:
        data['qwenNumberComparison'] = {'path': qwen_numbers_path.relative_to(ROOT).as_posix(),
                                       'sha256': sha(qwen_numbers_path), 'results': number_rows,
                                       'asr': qwen_numbers['asr']}
    if qwen17:
        data['qwen17Comparison'] = {'path': qwen17_path.relative_to(ROOT).as_posix(),
                                  'sha256': sha(qwen17_path), 'sampleIds': [row['id'] for row in qwen17_rows]}
    feedback = ('User listening: raw 8-step OmniVoice does not correctly read/inflect 3.14 either. '
                'Official number expansion additionally introduces a stumble and broken intonation. '
                'The earlier assistant interpretation of the raw fraction as acceptable was too strong. '
                'After later stress probes the user preferred OmniVoice over Qwen0.6B and1.7B in quality, '
                'but finds OmniVoice latency unacceptable for dialogue.')
    data['userListeningFeedback'] = feedback
    cosy_path = ROOT / 'docs/research/2026-11-03-cosyvoice3-local.json'
    if cosy_path.exists():
        data['cosyvoiceComparison'] = {'path': cosy_path.relative_to(ROOT).as_posix(), 'sha256': sha(cosy_path),
                                      'player': 'audio-examples/comparison/index.html'}
    chatter_path = ROOT / 'docs/research/2026-11-03-chatterbox-multilingual-v3.json'
    if chatter_path.exists():
        data['chatterboxComparison'] = {'path': chatter_path.relative_to(ROOT).as_posix(), 'sha256': sha(chatter_path),
                                       'player': 'audio-examples/comparison/index.html'}
    findings = [
        'Ordinary thermopaste speech is recovered by GigaAM at both 32 and 8 steps. Raw RTX3070/RTX4070/8GB is recovered by both ASR at 32 steps. At 8 steps the 3070 phrase degrades in both transcripts.',
        'Raw 8-step numbers preserve 2026,12,25 in transcripts; the decimal 3.14 is ambiguous (Whisper writes 3.4). Mixed English probes preserve iPhone/TypeScript but both ASR render GitHub approximately as git-hop; exact pronunciation requires listening.',
        'The built-in ru normalizer produces grammatical/semantic problems before synthesis: В две тысячи двадцать шесть году and три,четырнадцать секунды. Its RTX expansion improves the 8-step model-number transcripts on these samples, but it is not a universal improvement or a production frontend choice.',
        'Python CPU short:160.66s for3.84s speech. Primary 32-step cloned Vulkan requests:74.62-163.47s,RTF21.08-27.57. Raw 8-step cloned requests:34.05-70.24s,RTF5.73-6.40. One auto-voice 8-step request:14.83s for5.28s,RTF2.81. Native16-step short/iPhone:34.05/67.97s. Standard settings remain slow on this laptop.',
        'Later user listening preferred OmniVoice over Qwen0.6B and1.7B on the hard phrases, but current OmniVoice latency is unacceptable for dialogue. Qwen remains the historical synthetic voice reference; it is no longer the user quality leader. No final app model selection or TTS integration.',
    ]
    data['assessment'] = {'source': 'Assistant analysis of recorded timings and ASR; not human listening', 'findings': findings}
    REPORT.with_suffix('.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# OmniVoice: локальная проверка CPU и Vulkan', '', 'Дата: 3 ноября 2026. Отдельный опыт, без интеграции TTS в приложение.', '',
             '## Измерения', '', '| Образец | Шаги | Аудио, с | Синтез, с | RTF |', '|---|---:|---:|---:|---:|']
    for row in rows:
        lines.append(f'| {row["id"]} | {row["parameters"]["steps"]} | {row["wav"]["durationSeconds"]:.2f} | {row["synthesisSeconds"]:.2f} | {row["realTimeFactor"]:.2f} |')
    lines += ['', 'RTF < 1 означает генерацию быстрее длительности записи. Медиана по разным наборам текстов/числу шагов не выдаётся за чистое сравнение движков.', '',
              '## Наблюдения', '',
              'Обычная реплика про термопасту восстанавливается GigaAM на32 и8 шагах. Исходные RTX3070/RTX4070/8ГБ обе ASR восстанавливают на32 шагах; на8 шагах номер3070 искажается. На числах2026/12/25 результаты выглядят связно, но дробь3,14 спорна: Whisper выводит3,4. В английской пробе iPhone/TypeScript сохраняются, GitHub обе ASR передают примерно как «гитхоп»; фонетику оценить на слух.',
              'Встроенный ru-normalizer до синтеза даёт «В две тысячи двадцать шесть году» и «три,четырнадцать секунды». На RTX его явное развёртывание помогает восстановлению номеров в8-шаговом примере, однако универсального улучшения или решения для приложения это не доказывает.',
              'Уточнение пользователя после прослушивания: в исходном 8-шаговом примере дробь3,14 тоже читается/склоняется неверно. Штатное развёртывание дополнительно вызывает запинку и слом интонации. Прежняя оценка ассистента о корректности сырой дроби была слишком сильной.',
              'На этом ноутбуке стандартные32 шага с референсом очень медленные:74,62–163,47с на короткие реплики (RTF21,08–27,57). В8-шаговых сырых пробах с референсом RTF5,73–6,40. Один вариант без образца:14,83с на5,28с речи (RTF2,81). Это разные режимы качества/голоса и неконтролируемые условия, стабильные ускорения не утверждаются.',
              'После следующих стресс-проб пользователь предпочёл качество OmniVoice обеим версиям Qwen0.6B/1.7B, но задержку Omni считает неприемлемой для диалога. Qwen остаётся историческим синтетическим образцом голоса; текущее предпочтение качества — Omni. Финальная интеграция не согласована. Агент человеческое прослушивание не проводил.', '',
              '## Методика и ограничения', ''] + ['- ' + note for note in method]
    lines += ['', '## Проверка слов', '', f'GigaAM: {len(asr["results"])} полных WAV. Независимый Whisper small INT8 beam5: {len(whisper["results"])} примеров.',
              'Исходный текст, фактический текст после опциональной подготовки и обе расшифровки сохранены в JSON и в плеере.', '',
              '## Файлы и повторение', '', 'Плеер: `audio-examples/comparison/index.html`.',
              'Стенд/команды: `ml/omnivoice-tts/README.md`. Старые файлы проверены по SHA: ' + str(len(previous['sha256'])) + '.', '',
              '## Источники', '', '- https://github.com/k2-fsa/OmniVoice', '- https://huggingface.co/k2-fsa/OmniVoice',
              '- https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.3', '- https://github.com/0xShug0/audio.cpp/blob/v0.9.3/docs/models/omnivoice.md', '',
              'Код OmniVoice Apache-2.0; основные веса CC-BY-NC; отдельная лицензия Higgs-кодека сохранена. Эксперимент исследовательский.']
    REPORT.with_suffix('.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    (FOLDER / 'README.md').write_text('Общий плеер: ../comparison/index.html\nИсторический отчёт сохранён в docs/research.\n', encoding='utf-8')


if __name__ == '__main__':
    main()
