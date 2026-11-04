"""Validate CosyVoice native records, preserve comparisons, and render listening HTML."""
import hashlib
import json
from pathlib import Path
import wave

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'audio-examples/cosyvoice3-local'
REPORT = ROOT / 'docs/research/2026-11-03-cosyvoice3-local'


def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def check_wav(row):
    path = ROOT / row['wav']['path']
    assert sha(path) == row['wav']['sha256'], path
    with wave.open(str(path), 'rb') as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, 24000)
        assert abs(audio.getnframes() / 24000 - row['wav']['durationSeconds']) < .001


def main():
    config = load(Path(__file__).parent / 'cases.json')
    rows = [row for path in sorted(FOLDER.glob('*.json'))
            if (row := load(path)).get('valid') is True and row.get('engine', '').startswith('cosyvoice3-')]
    assert rows, 'No completed samples'
    asr = load(FOLDER / 'asr-results.json')
    recognized = {kind: {row['id']: row['recognizedText'] for row in asr[kind]} for kind in ('gigaam', 'whisper')}
    locks = {}
    native_locks = {}
    batches = {}
    for row in rows:
        check_wav(row)
        assert row['text'] == row['effectiveText'] == row['case']['text']
        assert row['text'] == next(item['text'] for item in config['cases'] if item['id'] == row['case']['id'])
        assert sha(FOLDER / (row['id'] + '.txt')) == hashlib.sha256(row['text'].encode('utf-8')).hexdigest()
        assert row['configSha256'] == sha(Path(__file__).parent / 'cases.json')
        assert sha(ROOT / row['reference']['path']) == row['reference']['sha256']
        precision = row['parameters']['precision']
        lock_path = Path(__file__).parent / ('model-' + precision + '-lock.json')
        assert row['modelLockSha256'] == sha(lock_path)
        locks[precision] = load(lock_path)
        native_path = ROOT / row.get('nativeLockPath', locks[precision]['nativeLockPath'])
        assert sha(native_path) == row['nativeLockSha256']
        native_locks[native_path.relative_to(ROOT).as_posix()] = load(native_path)
        assert row['eosVerified'] is False, 'Unmodified native release does not expose EOS evidence'
        batch = row['batch']
        assert sha(ROOT / batch['log']) == batch['logSha256']
        assert sha(ROOT / batch['requestFile']) == batch['requestSha256']
        batches[batch['log']] = batch
        native_log = (ROOT / batch['log']).read_text(encoding='utf-8', errors='replace')
        expected_buffer = 'Vulkan0' if row['parameters']['backend'] == 'vulkan' else 'CPU'
        for component in ('framework.s3_tokenizer', 'framework.campplus', 'cosyvoice3.ar', 'cosyvoice3.flow', 'framework.hift'):
            assert component + '.weights.buffer_name ' + expected_buffer in native_log, component
        for kind in recognized:
            item = next(item for item in asr[kind] if item['id'] == row['id'])
            assert item['sha256'] == row['wav']['sha256']
    assert all(set(values) == {row['id'] for row in rows} for values in recognized.values())
    for lock in locks.values():
        for name, entry in lock['files'].items():
            assert sha(ROOT / lock['directory'] / name) == entry['sha256']
    for lock in native_locks.values():
        for name, entry in lock['files'].items():
            assert sha(ROOT / lock['directory'] / name) == entry['sha256']
    preserved = load(FOLDER / 'preservation.json')
    for name, digest in preserved['sha256'].items():
        assert sha(ROOT / name) == digest, name
    old_qwen = load(ROOT / 'docs/research/2026-11-02-qwen-tts-performance.json')
    old_numbers = load(ROOT / 'docs/research/2026-11-03-qwen-tts-number-probes.json')
    qwen17 = load(ROOT / 'docs/research/2026-11-03-qwen-tts-1.7b.json')
    omni = load(ROOT / 'docs/research/2026-11-03-omnivoice-local-tts.json')
    small = [row for row in old_qwen['results'] if row['engine'] == 'python' and row['case'] in ('short', 'iphone', 'docker', 'gaming')]
    small += [row for row in old_numbers['results'] if row['engine'] == 'python']
    big = qwen17['results']
    omni_ids = {'native-f16-fa-bench-n32-short', 'native-f16-fa-bench-n32-iphone',
                'native-f16-fa-listening-n32-hardware', 'native-f16-fa-listening-n8-hardware',
                'native-f16-fa-listening-n8-numbers'}
    omnirefs = [row for row in omni['results'] if row['id'] in omni_ids]
    for row in small + big + omnirefs:
        check_wav(row)
    for case in config['cases']:
        if case['id'] == 'short-repeat':
            continue
        for group in (small, big, omnirefs):
            for row in group:
                case_id = row['case']['id'] if isinstance(row['case'], dict) else row['case']
                if case_id == case['id']:
                    assert row['text'] == case['text']
    method = [
        'CosyVoice3 0.5B-family GGUF provided by the audio.cpp uploader; Q8_0 is its default package, F32 if present is a separately labelled control. This is native audio.cpp inference, not official upstream Python parity. No silent substitution of a different model/backend.',
        'Pinned audio.cpp v0.9.3/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48. Existing Windows x64 Vulkan build and separately installed publisher CPU-portable build, labelled separately. The original Vulkan binary CPU path failed before synthesis with0xc000001d (illegal instruction), so it is not represented as a successful CPU measurement. No local CPU architecture tuning/rebuild. Existing native runtime unchanged.',
        'Same previous SYNTHETIC Russian Qwen Aiden reference and exact transcript as OmniVoice; no human recordings. zero_shot adds the native standard You are a helpful assistant.<|endofprompt|> boundary to the reference transcript. Russian is inferred from Cyrillic text; no separate Russian phoneme frontend or LLM preparation.',
        'The short compass control has the same text as the reference clip; it checks cloning/repeat behaviour, not an independent unseen utterance. Hardware/numbers/iPhone/Docker/gaming are different from the reference transcript.',
        'Primary text is unmodified. Default flow10 Euler steps/top_k25/automatic max and min speech tokens/seed42/eight threads. Alternative settings, if any, are explicitly labelled. Prefix/punctuation formatting is the native implementation; it does not expand target digits.',
        'Resident request wall time includes reference preparation/AR/flow/HiFT and excludes model loading and CLI WAV write. Batch wall including loading retained separately; first request has a cold reference, subsequent requests can reuse its cache. Ordinary desktop background/temperature/power not controlled.',
        'Unmodified release exposes no AR EOS/length finish reason or generated token count. CLI completion and WAV integrity are verified; EOS is NOT claimed. Native first decoded audio and device playback latency not measured. Offline implementation only; upstream streaming capability is not a measured result here.',
        'GigaAM CTC INT8 and independent Whisper small INT8 beam5 inspect complete WAVs only after TTS, with no source-text hints. ASR cannot judge accent, voice identity, stress, prosody or correct decimal grammar. User listening remains decisive.',
        'Historical Qwen/Omni references use their actual model/precision/voice settings and different recording times, so these are practical listening comparisons, not a controlled universal speed/quality ranking.'
    ]
    data = {'date': '2026-11-03', 'model': 'CosyVoice3 native GGUF', 'modelLocks': locks,
            'nativeLockSha256': rows[0]['nativeLockSha256'], 'config': config, 'results': rows, 'asr': asr,
            'methodology': method, 'previousFilesVerified': len(preserved['sha256']),
            'batchExecutions': list(batches.values()),
            'references': {'qwen06': [{'id': row['id'], 'wav': row['wav']} for row in small],
                           'qwen17': [{'id': row['id'], 'wav': row['wav']} for row in big],
                           'omni': [{'id': row['id'], 'wav': row['wav']} for row in omnirefs]},
            'assessment': {'source': 'Recorded timings and ASR; later user listening recorded separately',
                           'humanListeningByAgent': False}}
    data['assessment']['userListeningFeedback'] = 'User found overall voice acceptable, but described the decimal as garbage and number reading as inconsistent. OmniVoice remains the user quality leader.'
    chatter_path = ROOT / 'docs/research/2026-11-03-chatterbox-multilingual-v3.json'
    if chatter_path.exists():
        data['chatterboxComparison'] = {'path': chatter_path.relative_to(ROOT).as_posix(), 'sha256': sha(chatter_path),
                                       'player': 'audio-examples/comparison/index.html'}
    data['nativeLocks'] = {name: {'sha256': sha(ROOT / name), 'directory': lock['directory'],
                                'flavor': lock.get('flavor', 'vulkan'), 'files': len(lock['files'])}
                           for name, lock in native_locks.items()}
    failures = [item for path in FOLDER.glob('*.execution.json') if (item := load(path)).get('returnCode') != 0 or item.get('timedOut')]
    for item in failures:
        assert sha(ROOT / item['log']) == item['logSha256']
    data['failedExecutions'] = failures
    cutoff_path = FOLDER / 'cpu-cutoff.json'
    if cutoff_path.exists():
        data['cpuBoundedProbe'] = load(cutoff_path)
        method.append('CPU-portable short control completed in284.242s for3.56s audio (RTF79.84). The remaining six planned CPU requests were intentionally cancelled after this control; no complete CPU matrix is claimed. Its nonzero batch exit is recorded as this deliberate stop, separately from the original illegal-instruction failure.')
    findings = [
        'Vulkan Q8_0: nine retained WAVs, six distinct texts, one short repeat and two additional seed43 stress controls. Requests10.83-30.17s, RTF2.13-3.71. Offline generation remains slower than playback; upstream streaming/real-time claims are not reproduced here.',
        'RTX seed42 is recovered correctly by Whisper; seed43 becomes3070/470 rather than3070/4070. Do not infer reliable number handling from the first successful example.',
        'Numbers: both seeds give26th-year rather than a full2026 reading in both transcripts; Whisper writes3.14, but GigaAM has три целых четырнадцатые/четырнадцатый секунды rather than a clear hundredths construction. Fraction grammar still requires listening. Both ASR see an extra foreign-sounding tail only at seed42; it was not present in the input.',
        'Short compass and Docker text are recovered well. Whisper normalizes iPhone/GitHub/TypeScript, while Half-Life/Valve and portions of the longer gaming phrase have phonetic changes in the transcripts. No human accent/naturalness verdict by the agent.',
        'Vulkan short/repeat WAV hashes are identical despite13.80/10.83s request timings, illustrating cold/reference/background effects. CPU portable short differs acoustically and takes284.24s; it is a compatibility profile, not a tuned CPU performance ceiling.',
        'No TTS integration or final model selection. This is an evaluation of this pinned native Q8_0 path; official Python/F32 parity is not established.'
    ]
    data['assessment']['findings'] = findings
    data['backendEvidence'] = {name: [line for line in (ROOT / name).read_text(encoding='utf-8', errors='replace').splitlines()
                                    if '.weights.buffer_name ' in line] for name in batches}
    REPORT.with_suffix('.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = ['# CosyVoice3: локальные CPU/Vulkan пробы', '', 'Отдельный опыт без интеграции TTS в приложение.', '',
             '| Образец | Аудио,с | Запрос,с | RTF | AR decode,с | Flow DiT,с |', '|---|---:|---:|---:|---:|---:|']
    for row in rows:
        timers = row['nativeMetrics']
        lines.append(f'| {row["id"]} | {row["wav"]["durationSeconds"]:.2f} | {row["synthesisSeconds"]:.2f} | {row["realTimeFactor"]:.2f} | {timers.get("cosyvoice3.ar.decode.total_ms",0)/1000:.2f} | {timers.get("cosyvoice3.flow.dit_ms",0)/1000:.2f} |')
    lines += ['', 'RTF меньше1 — быстрее воспроизведения. Таймер запроса исключает загрузку модели/CLI сохранение WAV. '
              'Суммарное время каждого отдельного batch с загрузкой сохранено в JSON; первые запросы включают подготовку референса. '
              'Сравнение старых и новых времён описательное, условия ноутбука не фиксировались.', '',
              '## Наблюдения по ASR и скорости', '',
              'Vulkan:9WAV,6разных текстов, один повтор компаса и вторые seed43 для RTX/чисел. '
              'Запросы10,83–30,17с, RTF2,13–3,71. Это быстрее прежних Omni-проб в этой серии, но всё ещё медленнее воспроизведения, без измеренного streaming TTFA.', '',
              'RTX42 Whisper восстанавливает3070/4070, RTX43 —3070/470. Надёжного чтения номеров по двум попыткам нет.', '',
              'Числа: обе ASR дают «в26-мгоду», не полное чтение2026. Whisper печатает3,14, '
              'но GigaAM — «три целых четырнадцатые/четырнадцатый секунды», без ясной конструкции сотых. '
              'Обе ASR замечают лишний иноязычный хвост только у seed42, в исходном тексте его нет. '
              'Красивой записи3,14 от Whisper недостаточно для вывода о корректном произношении/склонении.', '',
              'Компас/Docker восстанавливаются хорошо. iPhone/GitHub/TypeScript Whisper нормализует, '
              'Half-Life/Valve и части длинной игровой фразы в расшифровках имеют фонетические изменения. '
              'Тембр/акцент/интонацию пользователь ещё не оценивал.', '',
              'Короткие Vulkan WAV до/после набора побитово совпадают, время13,80/10,83с различается. '
              'CPU portable:284,24с на3,56с речи. После этого контроля оставшиеся6CPUзапросов отменены явно; '
              'ранний сбой исходной CPU-ветки и намеренная остановка portable batch сохранены отдельно. '
              'Полная CPU-матрица/оптимальный CPU runtime не заявляются.', '',
              '## Проверки и ограничения', ''] + ['- ' + note for note in method]
    lines += ['', '## Последующее прослушивание пользователя', '',
              'Пользователь счёл общее звучание приемлемым, но дробь — неудачной («мусор»), числа — нестабильными. '
              'Лидером качества остаётся OmniVoice. Это оценка пользователя, не человеческое прослушивание агентом.']
    lines += ['', f'Сохранность прежних файлов по SHA: {len(preserved["sha256"])}. Новых WAV: {len(rows)}, полных ASR-проверок: {2*len(rows)}.', '',
              '## Расшифровки', '', 'Исходные тексты сохранены в cases.json, исходный TXT побитово совпадает с запросом.']
    for row in rows:
        lines += ['', '### ' + row['id'], '', row['text'], '']
        for kind in ('gigaam', 'whisper'):
            lines += [kind + ': ' + recognized[kind][row['id']], '']
    lines += ['', '## Файлы и повторение', '', 'Плеер: `audio-examples/comparison/index.html`. '
              'Стенд/команды: `ml/cosyvoice-tts/README.md`. WAV/логи не перезаписываются.', '',
              '## Источники', '', '- https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512',
              '- https://github.com/FunAudioLLM/CosyVoice',
              '- https://github.com/0xShug0/audio.cpp/blob/v0.9.3/docs/models/cosyvoice3.md',
              '- https://huggingface.co/audio-cpp/audio.cpp-gguf']
    REPORT.with_suffix('.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    (FOLDER / 'README.md').write_text('Общий плеер: ../comparison/index.html\nИсторический отчёт сохранён в docs/research.\n', encoding='utf-8')


if __name__ == '__main__':
    main()
