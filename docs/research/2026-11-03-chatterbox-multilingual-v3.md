# Chatterbox Multilingual V3: официальный CPU FP32

Отдельный опыт без интеграции в приложение. Явный выбор V3/ru, общие исходные тексты и синтетический русский reference.

| Образец | Аудио,с | Синтез,с | RTF | T3,с | S3Gen,с | Perth,с |
|---|---:|---:|---:|---:|---:|---:|
| python-v3-s42-short | 4.36 | 40.15 | 9.21 | 22.09 | 17.99 | 0.05 |
| python-v3-s42-hardware | 6.52 | 76.94 | 11.80 | 43.68 | 33.16 | 0.10 |
| python-v3-s43-hardware | 8.36 | 97.15 | 11.62 | 60.10 | 36.92 | 0.12 |
| python-v3-s42-numbers | 10.24 | 108.59 | 10.60 | 63.89 | 44.58 | 0.11 |
| python-v3-s43-numbers | 10.24 | 101.17 | 9.88 | 66.10 | 34.97 | 0.09 |
| python-v3-s42-iphone | 4.52 | 42.72 | 9.45 | 24.69 | 17.98 | 0.05 |
| python-v3-s42-docker | 8.28 | 89.32 | 10.79 | 45.23 | 43.90 | 0.18 |
| python-v3-s42-gaming | 12.20 | 148.13 | 12.14 | 96.80 | 51.22 | 0.10 |
| python-v3-s42-short-repeat | 4.36 | 38.63 | 8.86 | 21.86 | 16.73 | 0.05 |

RTF меньше1 — быстрее воспроизведения. Импорты/загрузка/conditionals отдельно сохранены в lifecycle, не скрыты в RTF. Фон/питание/температура не фиксировались; сравнение со старыми измерениями описательное.

Пользователь после прослушивания отверг Chatterbox: воспринимает китайский акцент и китайское произношение чисел. Параметры V3/ru и русский reference подтверждены. Смешение произношения мультиязычной моделью — гипотеза; причина не установлена.

## Наблюдения по ASR

Обе ASR сильно искажают RTX/номера/8ГБ у обоих seed и2026/12/25/3,14 в обоих числовых примерах. Часть чисел передаётся иноязычными или несловесными фрагментами. Надёжное чтение исходных русских чисел в этой конфигурации не показано.

Компас и повтор распознаются хорошо, их WAV побитово одинаковы. Docker передаётся как «докор»/«доктор»; iPhone искажается. Whisper нормализует часть английских имён, GigaAM сохраняет фонетические отличия. Произношение/акцент оценивает пользователь, агент не слушал аудио как человек.

Пробы используют стандартные upstream dependencies без optional russian_text_stresser. Это граница проверенной конфигурации, не утверждение о максимальном качестве модели с любым frontend/настройками.

## Методика

- Official pinned Chatterbox Multilingual V3 from_local(...,device=cpu,t3_model=v3), Russian ru. Default upstream is V2; it is explicitly overridden. FP32/eight threads/interop1, resident model, all checkpoint weights unmodified. Installed mtl_tts.py matches the pinned source SHA.
- Separate uv environment: official dependencies with CPU torch/torchaudio2.6, transformers5.2, numpy1.26. Source/Perth master references replaced by pinned GitHub snapshots; no previous environment/model/runtime modified.
- Exact prior API input texts. Official punc_norm/lowercase/NFKD/[ru] token preparation is preserved and recorded. Optional russian_text_stresser availability is recorded; no extra LLM/dictionary number expansion added. Built-in Russian stress helper falls back unchanged if its optional package is unavailable.
- Same previous SYNTHETIC Russian Qwen Aiden reference as Omni/Cosy; not a human recording. Reference conditionals prepared once. Compass target matches the reference transcript and is a cloning/repeat control; other five texts differ.
- Defaults exaggeration0.5, CFG0.5, temperature0.8, repetition1.2, min_p0.05, top_p1, max1000speech tokens. Six texts plus a short repeat and additional hardware/numbers seed43; all attempts retained. Same seeds across different model families do not imply paired acoustic outputs.
- T3 output must end in actual EOS6562 before codec decoding is accepted. Unmodified generate performs its final40ms-token trim and genuine Perth watermark. Wrappers measure T3/S3Gen/watermark only; no sampling/model changes. No manual pitch/tempo/volume processing.
- Synthesis includes default preprocessing/T3/S3Gen/trim/Perth. Imports/model loading/reference conditioning separately measured. Whole-WAV API only; streaming TTFA and physical playback latency not measured. Background/power/temperature uncontrolled; historical timings are descriptive, not a clean model speed ranking.
- ASR only after TTS: full WAV/no text hints, pinned GigaAM CTC INT8 and independent Whisper small INT8 beam5. Transcripts do not certify accent/prosody/voice identity/fraction grammar. User listening decides.
- Existing audio.cpp v0.9.3 Chatterbox tokenizer explicitly rejects ru; no unsupported native Russian fallback was used. No app integration, paid model calls or reading remote-api.txt.
- Official constructor also creates an unused Chinese segmenter. Its initial34.57MB spacy_ontonotes download is pinned to the hash published by spacy_pkuseg and copied into a model-local cache, with a pinned Cangjie HF snapshot for future offline startup. The initial Cangjie mapping warning affected only Chinese initialization, not ru processing. No Chinese segmentation is used on Russian text.

Проверены EOS всех9WAV,PCM16mono24kHz/SHA/точный TXT; ASR-проверок18. Старых файлов сохранено1317.

## Расшифровки

### python-v3-s42-short

Это компас? Он помогает определить стороны света.

gigaam: это компас он помогает определить стороны света

whisper: Это компас. Он помогает определить стороны света.

### python-v3-s42-hardware

Это RTX 3070, а не RTX 4070. На ней 8 ГБ памяти.

gigaam: это ртикс трисашнсибна а не ртикс тсибна на ней очего по памяти

whisper: Это RTX 307, а не RTX 477 на ней, у чего по памяти.

### python-v3-s43-hardware

Это RTX 3070, а не RTX 4070. На ней 8 ГБ памяти.

gigaam: этр ти икс три севен сетсе а нерти икс куатерсент сет севен на ней очьо гбу памяти

whisper: Это RTX 3.7.7, а не RTX 4.7.7, на ней очень гбопометие.

### python-v3-s42-numbers

В 2026 году мы записали 12 реплик. Точность выросла на 25 процентов, а среднее время ответа составило 3,14 секунды.

gigaam: в дмилвич сентендугду мы записали два сареплик точность выросла на процентов а среднее время ответа составило три ахтете секунды

whisper: В Дмилвич Синтосчет в Индукду мы записали два сыреплик. Точность выросла на вектищент процентов, а среднее время ответа составила три акцеты секунды.

### python-v3-s43-numbers

В 2026 году мы записали 12 реплик. Точность выросла на 25 процентов, а среднее время ответа составило 3,14 секунды.

gigaam: в дмиз гуду мы записали двазреликточность выросла нарцентов а среднее время ответа составило три бакаметапри секунды

whisper: В Дмитрии Вщесиза году мы записали два зареплика. Точность выросла на ферчискотрцентах, а среднее время ответа составила три боком этапли секунды.

### python-v3-s42-iphone

На iPhone можно открыть GitHub и посмотреть проект на TypeScript.

gigaam: на ифон можно открыть гитхоп и посмотреть проект на типискрипт

whisper: Наив он можно открыть GitHub и посмотреть проект на TypeScript.

### python-v3-s42-docker

О, это классика! Упаковка приложения со всеми зависимостями в единый образ — это же Docker (контейнеризация).

После штатного punc_norm: О, это классика! Упаковка приложения со всеми зависимостями в единый образ - это же Docker (контейнеризация).

gigaam: о это классика упаковка приложения со всеми зависимостями в единый образ это же докор контейнеризация

whisper: О, это классика! Упаковка приложения со всеми зависимостями в единый образ, это же доктор, контейнеризация.

### python-v3-s42-gaming

Ага, теперь пазл сложился: Half-Life — это же Valve! А портативная консоль, которая сейчас очень популярна, — это Steam Deck, ну и VR-шлем Index у них тоже есть. Так что мой ответ — Valve.

После штатного punc_norm: Ага, теперь пазл сложился, Half-Life - это же Valve! А портативная консоль, которая сейчас очень популярна, - это Steam Deck, ну и VR-шлем Index у них тоже есть. Так что мой ответ - Valve.

gigaam: ага теперь пазл сложился хоуф лайф это же валф аппортативная кансель которая сейчас очень популярна это стимдек ну и вошлем индекс у них тоже есть так что мой ответ валф

whisper: Ага, теперь пазл сложился Half-Life, это же Valve, а портативная канцель, которая сейчас очень популярна, это Steam Deck, ну и вошлем индекс у них тоже есть, так что мой ответ, Valve.

### python-v3-s42-short-repeat

Это компас? Он помогает определить стороны света.

gigaam: это компас он помогает определить стороны света

whisper: Это компас. Он помогает определить стороны света.

## Повторение и источники

Плеер: `audio-examples/chatterbox-multilingual-v3/index.html`. Команды/ограничения в `ml/chatterbox-tts/README.md`.

- https://github.com/resemble-ai/chatterbox
- https://huggingface.co/ResembleAI/chatterbox
- https://github.com/resemble-ai/Perth
