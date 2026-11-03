# CosyVoice3: локальные CPU/Vulkan пробы

Отдельный опыт без интеграции TTS в приложение.

| Образец | Аудио,с | Запрос,с | RTF | AR decode,с | Flow DiT,с |
|---|---:|---:|---:|---:|---:|
| q8_0-cpu-main-n10-s42-short | 3.56 | 284.24 | 79.84 | 4.34 | 256.33 |
| q8_0-vulkan-main-n10-s42-docker | 7.88 | 18.16 | 2.30 | 4.26 | 12.19 |
| q8_0-vulkan-main-n10-s42-gaming | 12.96 | 30.17 | 2.33 | 7.18 | 20.33 |
| q8_0-vulkan-main-n10-s42-hardware | 6.36 | 13.53 | 2.13 | 3.16 | 8.72 |
| q8_0-vulkan-main-n10-s42-iphone | 4.32 | 11.36 | 2.63 | 2.30 | 7.95 |
| q8_0-vulkan-main-n10-s42-numbers | 11.60 | 24.94 | 2.15 | 5.65 | 16.68 |
| q8_0-vulkan-main-n10-s42-short-repeat | 3.72 | 10.83 | 2.91 | 2.54 | 7.29 |
| q8_0-vulkan-main-n10-s42-short | 3.72 | 13.80 | 3.71 | 2.93 | 7.54 |
| q8_0-vulkan-main-n10-s43-hardware | 6.80 | 18.94 | 2.79 | 4.30 | 12.48 |
| q8_0-vulkan-main-n10-s43-numbers | 10.48 | 27.19 | 2.59 | 6.35 | 18.20 |

RTF меньше1 — быстрее воспроизведения. Таймер запроса исключает загрузку модели/CLI сохранение WAV. Суммарное время каждого отдельного batch с загрузкой сохранено в JSON; первые запросы включают подготовку референса. Сравнение старых и новых времён описательное, условия ноутбука не фиксировались.

## Наблюдения по ASR и скорости

Vulkan:9WAV,6разных текстов, один повтор компаса и вторые seed43 для RTX/чисел. Запросы10,83–30,17с, RTF2,13–3,71. Это быстрее прежних Omni-проб в этой серии, но всё ещё медленнее воспроизведения, без измеренного streaming TTFA.

RTX42 Whisper восстанавливает3070/4070, RTX43 —3070/470. Надёжного чтения номеров по двум попыткам нет.

Числа: обе ASR дают «в26-мгоду», не полное чтение2026. Whisper печатает3,14, но GigaAM — «три целых четырнадцатые/четырнадцатый секунды», без ясной конструкции сотых. Обе ASR замечают лишний иноязычный хвост только у seed42, в исходном тексте его нет. Красивой записи3,14 от Whisper недостаточно для вывода о корректном произношении/склонении.

Компас/Docker восстанавливаются хорошо. iPhone/GitHub/TypeScript Whisper нормализует, Half-Life/Valve и части длинной игровой фразы в расшифровках имеют фонетические изменения. Тембр/акцент/интонацию пользователь ещё не оценивал.

Короткие Vulkan WAV до/после набора побитово совпадают, время13,80/10,83с различается. CPU portable:284,24с на3,56с речи. После этого контроля оставшиеся6CPUзапросов отменены явно; ранний сбой исходной CPU-ветки и намеренная остановка portable batch сохранены отдельно. Полная CPU-матрица/оптимальный CPU runtime не заявляются.

## Проверки и ограничения

- CosyVoice3 0.5B-family GGUF provided by the audio.cpp uploader; Q8_0 is its default package, F32 if present is a separately labelled control. This is native audio.cpp inference, not official upstream Python parity. No silent substitution of a different model/backend.
- Pinned audio.cpp v0.9.3/41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48. Existing Windows x64 Vulkan build and separately installed publisher CPU-portable build, labelled separately. The original Vulkan binary CPU path failed before synthesis with0xc000001d (illegal instruction), so it is not represented as a successful CPU measurement. No local CPU architecture tuning/rebuild. Existing native runtime unchanged.
- Same previous SYNTHETIC Russian Qwen Aiden reference and exact transcript as OmniVoice; no human recordings. zero_shot adds the native standard You are a helpful assistant.<|endofprompt|> boundary to the reference transcript. Russian is inferred from Cyrillic text; no separate Russian phoneme frontend or LLM preparation.
- The short compass control has the same text as the reference clip; it checks cloning/repeat behaviour, not an independent unseen utterance. Hardware/numbers/iPhone/Docker/gaming are different from the reference transcript.
- Primary text is unmodified. Default flow10 Euler steps/top_k25/automatic max and min speech tokens/seed42/eight threads. Alternative settings, if any, are explicitly labelled. Prefix/punctuation formatting is the native implementation; it does not expand target digits.
- Resident request wall time includes reference preparation/AR/flow/HiFT and excludes model loading and CLI WAV write. Batch wall including loading retained separately; first request has a cold reference, subsequent requests can reuse its cache. Ordinary desktop background/temperature/power not controlled.
- Unmodified release exposes no AR EOS/length finish reason or generated token count. CLI completion and WAV integrity are verified; EOS is NOT claimed. Native first decoded audio and device playback latency not measured. Offline implementation only; upstream streaming capability is not a measured result here.
- GigaAM CTC INT8 and independent Whisper small INT8 beam5 inspect complete WAVs only after TTS, with no source-text hints. ASR cannot judge accent, voice identity, stress, prosody or correct decimal grammar. User listening remains decisive.
- Historical Qwen/Omni references use their actual model/precision/voice settings and different recording times, so these are practical listening comparisons, not a controlled universal speed/quality ranking.
- CPU-portable short control completed in284.242s for3.56s audio (RTF79.84). The remaining six planned CPU requests were intentionally cancelled after this control; no complete CPU matrix is claimed. Its nonzero batch exit is recorded as this deliberate stop, separately from the original illegal-instruction failure.

## Последующее прослушивание пользователя

Пользователь счёл общее звучание приемлемым, но дробь — неудачной («мусор»), числа — нестабильными. Лидером качества остаётся OmniVoice. Это оценка пользователя, не человеческое прослушивание агентом.

Сохранность прежних файлов по SHA: 1013. Новых WAV: 10, полных ASR-проверок: 20.

## Расшифровки

Исходные тексты сохранены в cases.json, исходный TXT побитово совпадает с запросом.

### q8_0-cpu-main-n10-s42-short

Это компас? Он помогает определить стороны света.

gigaam: это компас он помогает определить стороны света

whisper: Это компас? Он помогает определить стороны света.


### q8_0-vulkan-main-n10-s42-docker

О, это классика! Упаковка приложения со всеми зависимостями в единый образ — это же Docker (контейнеризация).

gigaam: о это классика упаковка приложения со всеми зависимостями в единый образ это же докер контейнеризация

whisper: О, это классика! Упаковка приложения со всеми зависимостями в единый образ. Это же докер контейнеризация.


### q8_0-vulkan-main-n10-s42-gaming

Ага, теперь пазл сложился: Half-Life — это же Valve! А портативная консоль, которая сейчас очень популярна, — это Steam Deck, ну и VR-шлем Index у них тоже есть. Так что мой ответ — Valve.

gigaam: ага теперь пазл сложился хафлайф это же валф а портативная консоль которая сейчас очень популярна это стим дек ну и виаршлем индекс у них тоже есть так что мой ответ валф

whisper: Ага, теперь паззл сложился. Хоффлайф – это же Валф, аппартативная консор, которая сейчас очень популярна – это Steam Deck, ну и VR-шлем индекс у них тоже есть, так что мой ответ – Валф.


### q8_0-vulkan-main-n10-s42-hardware

Это RTX 3070, а не RTX 4070. На ней 8 ГБ памяти.

gigaam: это арти икс тридцать семьдесят а не арти икс сорок семьдесят на ней восемь гигабайт памяти

whisper: Это RTX 3070, а не RTX 4070, на ней 8 гигабайт памяти.


### q8_0-vulkan-main-n10-s42-iphone

На iPhone можно открыть GitHub и посмотреть проект на TypeScript.

gigaam: на айфон можно открыть гэтхаб и посмотреть проект на тайпскрипт

whisper: На iPhone можно открыть Github и посмотреть проект на TypeScript.


### q8_0-vulkan-main-n10-s42-numbers

В 2026 году мы записали 12 реплик. Точность выросла на 25 процентов, а среднее время ответа составило 3,14 секунды.

gigaam: в двадцать шестом году мы записали двенадцать реплик точность выросла на двадцать пять процентов а среднее время ответа составило три целых четырнадцатые секунды омбаздруа

whisper: В 26-м году мы записали 12 реплиг, точность выросла на 25%, а среднее время ответа составила 3,14 секунды. Ом-ба-з-друа!


### q8_0-vulkan-main-n10-s42-short-repeat

Это компас? Он помогает определить стороны света.

gigaam: это компас он помогает определить стороны света

whisper: Это компас, он помогает определить стороны света.


### q8_0-vulkan-main-n10-s42-short

Это компас? Он помогает определить стороны света.

gigaam: это компас он помогает определить стороны света

whisper: Это компас, он помогает определить стороны света.


### q8_0-vulkan-main-n10-s43-hardware

Это RTX 3070, а не RTX 4070. На ней 8 ГБ памяти.

gigaam: это эртиикс тридцать семьдесят а не эртиикс четыресемьдесят на ней восемь гигабайт памяти

whisper: Это RTX 3070, а не RTX 470, на ней 8 гигабайт памяти.


### q8_0-vulkan-main-n10-s43-numbers

В 2026 году мы записали 12 реплик. Точность выросла на 25 процентов, а среднее время ответа составило 3,14 секунды.

gigaam: в двадцать шестом году мы записали двенадцать реплик точность выросла на двадцать пять процентов а среднее время ответа составило три целых четырнадцатый секунды

whisper: В 26-м году мы записали 12 реплиг, точность выросла на 25%, а среднее время ответа составила 3,14 секунды.


## Файлы и повторение

Плеер: `audio-examples/cosyvoice3-local/index.html`. Стенд/команды: `ml/cosyvoice-tts/README.md`. WAV/логи не перезаписываются.

## Источники

- https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512
- https://github.com/FunAudioLLM/CosyVoice
- https://github.com/0xShug0/audio.cpp/blob/v0.9.3/docs/models/cosyvoice3.md
- https://huggingface.co/audio-cpp/audio.cpp-gguf
