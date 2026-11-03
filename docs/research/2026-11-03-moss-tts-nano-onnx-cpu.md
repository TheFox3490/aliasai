# MOSS-TTS-Nano: ONNX CPU на i7-1355U

Дата: 3 ноября 2026. Отдельный эксперимент; TTS приложения и вкладка «Синтез» не менялись.

## Профили

| Голос / потоки | Медиана RTF | Первый PCM-блок, медиана | Пик host RAM | Повтор WAV |
|---|---:|---:|---:|---|
| Adam-t4 | 2.643 | 0.968 с | 1.71 ГиБ | True |
| Ava-t1 | 1.122 | 0.588 с | 1.75 ГиБ | True |
| Ava-t2 | 2.334 | 1.215 с | 1.74 ГиБ | True |
| Ava-t4 | 1.203 | 0.544 с | 1.74 ГиБ | True |
| Ava-t8 | 4.270 | 1.337 с | 1.75 ГиБ | True |
| qwen-reference-t4 | 1.292 | 0.522 с | 1.89 ГиБ | True |

RTF < 1 означает генерацию быстрее длительности WAV. Быстрый первый блок не гарантирует непрерывное воспроизведение.

## Наблюдения

На четырёх исходных текстах Ava/1 поток: медиана RTF 1.122, первый внутренний PCM-блок 0.588 с, пик host working set 1.75 ГиБ. Генерация всё ещё немного медленнее воспроизведения. Холодный запуск до полного короткого WAV — 26.36 с; в диалоговом приложении модель следует держать загруженной.
Обычные русские реплики про компас и термопасту GigaAM восстанавливает в основном связно. На числах, времени/цене, RTX и части латинских названий получены серьёзные потери и замены. Десять подозрительных WAV перепроверены Whisper без подсказок: проблемы не ограничиваются одной GigaAM. Например, RTX-пробы у обеих ASR не сохраняют исходное содержание, дата/цена 1500 рублей тоже распознаются неверно.
Русский синтетический образец Qwen проблему на этих тестах не устранил. Человеческое прослушивание агент не проводил; естественность, ударения и точное английское произношение следует оценить в плеере. Вывод ограничен этими весами/голосами/настройками, не всей архитектурой и не всеми возможными референсами.
Рекомендация ассистента: пока не выбирать эту конфигурацию для интеграции как надёжное чтение произвольного исходного текста. Следующий предложенный кандидат — OmniVoice; он в этом этапе не устанавливался.

## Методика и ограничения

- Sequential resident ONNX CPU runs, default fixed sampled-frame graph. Seed42, no extra quantization, pitch/tempo/volume processing or LLM calls.
- All source texts are frozen. WeText is disabled because upstream language routing is English/Chinese only. Raw cases also disable robust cleanup. Actual prepared text and upstream text chunks are retained.
- Upstream API imports torch/torchaudio for reference loading; neural TTS and codec execute via ONNX Runtime CPU. This is not a claim of a torch-free Python environment.
- First PCM timing is observed when the internal streaming codec returns a nonempty decoded block, after input preparation/prefill. It excludes model loading, playback-device latency and app transport. The synchronous official synthesize API buffers audio; AliasAI still has no connected TTS.
- RTF includes internal streaming generation, codec decode, any upstream inter-chunk pauses in audio duration, and WAV saving. Historical Qwen/Silero measurements used different models, voices, formats and runtimes, not a controlled precision-matched speed comparison.
- Ava/Adam presets use English reference voices. qwen-reference clones an existing SYNTHETIC Russian Qwen Aiden WAV, not a human. Its first request includes reference encoding, subsequent requests reuse codes.
- Single desktop pass per profile. No fixed CPU frequency/temperature or background OS load controls. The initial Ava-t4 short was a separate smoke process; the resumed Docker request also loaded a fresh runtime. Per-request cold flags remain explicit.
- A process CPU sample during the benchmark found concurrent Chrome CPU load. User processes were not stopped. Observed thread-profile differences cannot be attributed solely to thread count; background sample is retained in the JSON report.
- Model stop confirmed for every text chunk; capped or failed outputs are diagnostic only. Native stereo 48kHz PCM16, no postprocessing. ASR is a word sanity check, not a listening score for timbre, stress, naturalness or English pronunciation.

## Тексты и прослушивание

Успешных вызовов: 50. Диагностических неудач: 0. GigaAM-проверок полных WAV: 32; независимых Whisper-проверок подозрительных примеров: 10.
Плеер: `audio-examples/moss-tts-nano-onnx/index.html`. Исходные ответы DeepSeek Docker/gaming и контроль компаса совпадают с Qwen/Silero; iPhone/GitHub/TypeScript — подготовленный тест.
Дополнительно: прежние русские ответы DeepSeek, омографы, даты/время/числа, RTX и Kubernetes, три варианта пунктуации.
Развёрнутые исходные данные, исходные/эффективные тексты, SHA WAV, блоки потока и расшифровки — в соседнем JSON.

## Повторение

```powershell
uv sync --project ml/moss-tts --frozen --python 3.12 --link-mode copy
.\ml\moss-tts\.venv\Scripts\python.exe ml/moss-tts/prepare.py
.\ml\moss-tts\run.ps1 -Mode All
.\.venv\Scripts\python.exe ml/moss-tts/check_audio.py
.\.venv\Scripts\python.exe ml/moss-tts/diagnose_whisper.py
.\ml\moss-tts\.venv\Scripts\python.exe ml/moss-tts/preservation.py --verify
.\ml\moss-tts\.venv\Scripts\python.exe ml/moss-tts/summarize.py
```

Source clone must be at the pinned revision in model-lock.json. Existing WAVs are verified and never overwritten.

## Источники

- https://github.com/OpenMOSS/MOSS-TTS-Nano
- https://huggingface.co/OpenMOSS-Team/MOSS-TTS-Nano-100M-ONNX
- https://huggingface.co/OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano-ONNX
