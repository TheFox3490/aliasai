# OmniVoice: локальная проверка CPU и Vulkan

Дата: 3 ноября 2026. Отдельный опыт, без интеграции TTS в приложение.

## Измерения

| Образец | Шаги | Аудио, с | Синтез, с | RTF |
|---|---:|---:|---:|---:|
| bench-t4-n32-short | 32 | 3.84 | 160.66 | 41.84 |
| native-f16-fa-bench-n32-short | 32 | 3.54 | 74.62 | 21.08 |
| native-f16-fa-bench-n32-iphone | 32 | 4.28 | 114.50 | 26.75 |
| native-f16-fa-listening-n8-thermopaste | 8 | 6.40 | 36.69 | 5.73 |
| native-f16-fa-listening-n8-numbers | 8 | 10.99 | 70.24 | 6.39 |
| native-f16-fa-listening-n8-hardware | 8 | 5.32 | 34.05 | 6.40 |
| native-f16-fa-listening-n32-thermopaste | 32 | 6.03 | 163.47 | 27.11 |
| native-f16-fa-listening-n32-hardware | 32 | 5.36 | 147.77 | 27.57 |
| native-f16-fa-normalized-n8-numbers | 8 | 12.02 | 46.81 | 3.89 |
| native-f16-fa-normalized-n8-hardware | 8 | 6.60 | 43.82 | 6.64 |
| native-f16-fa-auto-n8-thermopaste | 8 | 5.28 | 14.83 | 2.81 |
| native-f16-fa-fast-n16-short | 16 | 3.55 | 34.05 | 9.59 |
| native-f16-fa-fast-n16-iphone | 16 | 4.55 | 67.97 | 14.94 |

RTF < 1 означает генерацию быстрее длительности записи. Медиана по разным наборам текстов/числу шагов не выдаётся за чистое сравнение движков.

## Наблюдения

Обычная реплика про термопасту восстанавливается GigaAM на32 и8 шагах. Исходные RTX3070/RTX4070/8ГБ обе ASR восстанавливают на32 шагах; на8 шагах номер3070 искажается. На числах2026/12/25 результаты выглядят связно, но дробь3,14 спорна: Whisper выводит3,4. В английской пробе iPhone/TypeScript сохраняются, GitHub обе ASR передают примерно как «гитхоп»; фонетику оценить на слух.
Встроенный ru-normalizer до синтеза даёт «В две тысячи двадцать шесть году» и «три,четырнадцать секунды». На RTX его явное развёртывание помогает восстановлению номеров в8-шаговом примере, однако универсального улучшения или решения для приложения это не доказывает.
Уточнение пользователя после прослушивания: в исходном 8-шаговом примере дробь3,14 тоже читается/склоняется неверно. Штатное развёртывание дополнительно вызывает запинку и слом интонации. Прежняя оценка ассистента о корректности сырой дроби была слишком сильной.
На этом ноутбуке стандартные32 шага с референсом очень медленные:74,62–163,47с на короткие реплики (RTF21,08–27,57). В8-шаговых сырых пробах с референсом RTF5,73–6,40. Один вариант без образца:14,83с на5,28с речи (RTF2,81). Это разные режимы качества/голоса и неконтролируемые условия, стабильные ускорения не утверждаются.
После следующих стресс-проб пользователь предпочёл качество OmniVoice обеим версиям Qwen0.6B/1.7B, но задержку Omni считает неприемлемой для диалога. Qwen остаётся историческим синтетическим образцом голоса; текущее предпочтение качества — Omni. Финальная интеграция не согласована. Агент человеческое прослушивание не проводил.

## Методика и ограничения

- Official Python CPU FP32/SDPA was checked on one short utterance. It was too slow for a full matrix, so additional samples use portable audio.cpp v0.9.3 on Intel Iris Xe Vulkan, F16 generator storage and opt-in Flash Attention. The codec keeps native precision. Original SafeTensors files are shared and unchanged.
- Python and C++ RNG/arithmetic/preprocessing differ; equal seed does not imply identical speech across engines. The reference is a previous SYNTHETIC Russian Qwen Aiden clip, not a human recording. Auto mode has no reference and is a separately labelled probe.
- Auto mode uses a shorter unconditioned input and a different estimated duration/voice. Its faster single timing is not a controlled measurement of reference overhead or proof of stable speaker identity across a dialogue.
- 32 is the default diffusion step count. Reduced 16/8-step results are explicit speed/quality experiments. These complete a fixed estimated audio duration, not EOS-terminated text generation. Step completion is verified but does not prove word completeness.
- Primary texts are unmodified. The separately labelled normalized variants apply the pinned official Python normalize_text function with num2words ru BEFORE the native call. This is not an LLM call or a pronunciation dictionary. It replaces digit sequences; punctuation, units, grammatical agreement and model-name semantics are not fully handled.
- Upstream default reference/output processing remains enabled (silence cleanup, RMS adjustment, fades and edge padding). No additional pitch/tempo/volume processing is applied by this experiment.
- Python synthesis timing includes first reference encoding and internal audio decoding/postprocessing; native resident request time includes preparation/inference/decoding/postprocessing, excludes model load and CLI WAV save. Batch total includes load. Short standalone native probes have separate load-inclusive CLI metrics.
- Internal first decoded audio was observed in the Python control only; native streaming TTFA and speaker-device latency were not measured. Neither path exposes model-native incremental audio in this experiment; audio.cpp offers text-chunk pseudo-streaming, not tested here.
- Ordinary balanced-power desktop, no fixed frequency/temperature/background workload controls. Bit-identical native short WAV had very different standalone/batch latency. Do not infer stable acceleration factors or a guaranteed worst-case delay from these single passes.
- GigaAM/Whisper never run concurrently with TTS timings. Initial smoke word checks were performed between completed batches; the final pass follows all generation. No source-text hints. ASR cannot assess naturalness, voice identity, stress or exact English pronunciation. Human listening by the user remains necessary.

## Проверка слов

GigaAM: 13 полных WAV. Независимый Whisper small INT8 beam5: 7 примеров.
Исходный текст, фактический текст после опциональной подготовки и обе расшифровки сохранены в JSON и в плеере.

## Файлы и повторение

Плеер: `audio-examples/omnivoice-cpu/index.html`.
Стенд/команды: `ml/omnivoice-tts/README.md`. Старые файлы проверены по SHA: 638.

## Источники

- https://github.com/k2-fsa/OmniVoice
- https://huggingface.co/k2-fsa/OmniVoice
- https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.3
- https://github.com/0xShug0/audio.cpp/blob/v0.9.3/docs/models/omnivoice.md

Код OmniVoice Apache-2.0; основные веса CC-BY-NC; отдельная лицензия Higgs-кодека сохранена. Эксперимент исследовательский.

## Дополнение: Qwen на тех же RTX и числах

В плеер добавлены четыре новых WAV: исходные hardware/numbers через исправленный Vulkan и официальный Python FP32, Aiden/Russian/seed42. Тексты не развёрнуты и полностью совпадают с исходными OmniVoice. EOS всех четырёх проверен, GigaAM и Whisper сохранены под спойлерами. Общее лидерство по этим пробам не утверждается: Qwen тоже даёт спорные числа/дробь в расшифровках; произношение и интонацию сравнивает пользователь.

Подробный отчёт: `docs/research/2026-11-03-qwen-tts-number-probes.md`.

## Дополнение: официальный Qwen1.7B

Добавлены6 новых CPU FP32 WAV без подготовки текста/instruct: RTX и числа с seed42/43, компас и iPhone с seed42. Прежние0.6B Python и Omni сохранены. Отдельный плеер `audio-examples/qwen3-tts-1.7b-20261103/index.html`, отчёт `docs/research/2026-11-03-qwen-tts-1.7b.md`. Это проверка качества старшей модели, не измерение её Vulkan-версии.
