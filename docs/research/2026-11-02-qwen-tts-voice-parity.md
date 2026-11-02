# Aiden: локализация расхождения Python и llama.cpp

Подтверждены и исправлены две практические проблемы: в прежний Python-контроль42
попал завершающий CRLF из TXT, а native code predictor игнорировал температуру0.9.
Дополнительно устранено округление conditioning embeddings в новом варианте GGUF.
Смена диктора или систематическое повышение pitch native-декодером не подтверждены.

Новые примеры для прослушивания:
audio-examples/qwen3-tts-voice-parity/controls.html — все подряд seed42–47,
Python и исправленный native, без выбора «удачных» дублей.
index.html в той же папке содержит контроли одинаковых кодов и CRLF.
Агент не проводил человеческое прослушивание; акустическая идентичность Aiden
не устанавливается по ASR/F0. В приложение TTS не интегрирован.

## 1. Причинный контроль текста: обнаружен CRLF

Уточнение прежнего отчёта 2026-11-02-qwen-tts-voice-variation.md: пара42 не была
строго matched по фактическому входу модели. Старый synthesize.cjs читал TXT
без trim. Файл03-aiden.txt содержит в конце CRLF, и Python получил
`«…света.\r\n»`, тогда как native CLI получил `«…света.»`.
Qwen передаёт эти символы в assistant text, они меняют prompt и просодию.

Эксперимент с неизменными seed42/max_new_tokens1024/голосом Aiden:

| Вход Python | WAV | Длительность | Грубая медиана F0 |
|---|---|---:|---:|
| С CRLF | python-crlf42.wav | 4.40с | 126Гц |
| Без CRLF | python-nocrlf1024-42.wav | 4.08с | 179Гц |

CRLF-вариант **побитово воспроизвёл** прежний Python42:
SHA cb06c092d8d79acdf7dd9b8ebcb99042d6c49cf39700d9b7ea18c82419e547b5.
Вариант без CRLF совпал с новым контролем512:
SHA ecb62f3f6114f0bc84b31c9dfc64653fa9a71cb0626223fd8b960b91efa0f263.
Значение лимита512/1024 в этом контроле результат не изменило, оба завершились EOS.

Поэтому старый контраст Python126/native200 нельзя целиком приписывать движку,
а старый диапазон Python126–182 нельзя использовать как чистый эффект seed.
Перевод строки причинно объяснил переход126→179 внутри одного Python/seed.
Оставшееся различие между реализациями исследовалось отдельно.

Исправлен **только standalone CLI** synthesize.cjs: удаляется BOM, CRLF/CR
нормализуются в LF, внешние пробелы/переводы строки обрезаются; внутренние
переводы строки сохраняются. Sidecar теперь содержит raw/effective text и SHA.
Рабочий worker и его контракт не менялись. Запуск того же TXT через исправленный
CLI дал ровно ecb62f3f… контрольного WAV без CRLF. Старые записи не заменялись.

## 2. Cross-decode: декодер не создаёт крупный сдвиг тона

В отдельной диагностической сборке сохранены полные codec IDs[T,16] только
после codec EOS; одинаковые ID декодированы обеими реализациями.

| Контроль | Correlation waveform | Relative L2 |
|---|---:|---:|
| Python IDs51×16: Python FP32 против прежнего native decoder | 0.99999975 | 0.0719% |
| Те же Python IDs: decoder с точным GELU | 0.99999982 | 0.0605% |
| Native IDs47×16: Python decoder против исходного native PCM16 | 0.99999955 | 0.0945% |

Длины совпадают:1920отсчётов на кадр,24кГц. F0 при cross-decode сохранилась:
Python IDs179Гц в обоих декодерах, native IDs200Гц в обоих.
Обратный контроль включает ошибку квантования PCM16 исходного WAV;
первые два сравнивают float32 PCM напрямую.

Диагностический native-trace42.wav побитово совпал со старым02/03,
SHA56fea9cc…, следовательно сам экспорт кодов результат не изменил.
Для этих двух трасс крупное отличие возникает **до vocoder**, в генерации кодов.
Это не доказательство равенства декодеров для всех возможных аудио/длин.

## 3. Исправлена реальная ошибка predictor temperature

Штатный b12032 создавал mtmd_gen_inp.temp0.9, но Qwen code predictor не использовал
его в графе. Реально применялась1.0. Исправление передаёт inverse temperature
как graph input и масштабирует logits до top-k/top-p.
Это коррекция семплера по официальным параметрам, без pitch shifting.

Контроль на прежнем GGUF, seed42:

- prompt, первое normalized hidden и prefill logits до/после исправления
  совпали побитово;
- первый semantic code1995 и первые acoustic506/1114 совпали;
- начиная с четвёртого codebook изменились выборки:
  прежний1093, исправленный944;
- дальнейшая авторегрессия различается:47кадров против54, оба с codec EOS.

Так локализован эффект изменения именно acoustic sampling. Исправление GELU
не может менять эти коды: vocoder output не подаётся обратно в генератор.
Одинаковые seed между Torch и C++ по-прежнему не означают одинаковые RNG streams.

ConvNeXt decoder также переведён с tanh GELU на erf GELU, соответствующий
Python nn.GELU(). Cross-decode подтвердил небольшое улучшение waveform parity,
но это изменение не объясняло первоначальное крупное расхождение F0.

## 4. Численная проверка prompt и backbone

Конвертер сворачивал text projection MLP в исходном BF16 и затем Q8.
Baseline выполняет MLP в FP32. Добавлен opt-in FP32 fold без изменения HFвесов
или upstream source. Созданы отдельные контрольные экспорты:

| Вариант | Размер | Назначение |
|---|---:|---|
| F32 + FP32 fold | 2415396192байта | Численный контроль |
| Q8_0 + FP32 fold | 646210912байт | Промежуточный контроль |
| Q8_0 transformer + F32 embedding table | 1112474976байт | Исправленные примеры для прослушивания |

Для третьего варианта исходные text/speaker rows сохраняются в FP32.
Mmproj используется прежний, SHA51bc7b98…; исходные GGUF не заменялись.
Все SHA/команды quantize закреплены ml/tts/voice-parity-model-lock.json.

Первый чистый prefill на одинаковом26×1024 prompt, без сэмплирования:

| Native вариант | Prompt relative L2 | Hidden relative L2 | Logits relative L2 |
|---|---:|---:|---:|
| Прежний Q8 | 1.173% | 4.159% | 2.259% |
| Исправленный Q8 + F32 embeddings | ≈0.0000098% | 3.604% | 2.230% |
| F32 контроль | ≈0.0000098% | 0.0678% | 0.0377% |

F32 top10 logits совпали10/10, cosine0.99999993. Непосредственный Python forward
точно воспроизвёл захваченный первый hidden. Крупной ошибки порядка/позиции
prompt или архитектуры backbone в этой точке не обнаружено.
Дополнительный F32 KV-cache контроль эти цифры не изменил.

Сохранение embeddings устранило измеренную ошибку conditioning, но квантование
остальных весов остаётся. Это не обещание побитовой авторегрессии или одинакового
тембра каждого стохастического дубля. Teacher-forced проверка покрывает начальный
prefill, не все predictor logits/кадры возможного диалога.

## 5. Контроли вариативности и прослушивание

Сначала проверены42–44, затем до следующей генерации заданы подряд45–47.
Все эти seed сохранены, точный текст без CRLF одинаковый; варианты не отбирались
по удачному звучанию и не заменялись повторными дублями.
Числа/codec provenance каждого дубля — 2026-11-02-qwen-tts-voice-controls.json.
| Seed | Python, грубая медиана F0 | Исправленный native |
|---|---:|---:|
| 42 | 179Гц | 158Гц |
| 43 | 182Гц | 169Гц |
| 44 | 182Гц | 188Гц |
| 45 | 144Гц | 148Гц |
| 46 | 160Гц | 122Гц |
| 47 | 128Гц | 188Гц |

Диапазон медиан Python128–182Гц, native122–188Гц; три native ниже Python,
три выше. Новые контроли показывают вариативность уже внутри официального Python
при одинаковом тексте без CRLF. Это отдельное наблюдение, которое не оправдывает
прежний некорректный matched-контроль. Шесть seed — описательные данные,
не статистический speaker-identity benchmark и не доказательство равенства тембра.

Первые три corrected native реплики независимо распознаны Whisper-small
без initial_prompt/hotwords: «Это компас. Он помогает определить стороны света.»
Это проверка разборчивости слов, не естественности/тембра.
Все опубликованные генерации имеют полный EOS; cross-decode использует
только проверенные полные исходные codec traces.

F0 — тот же грубый Hann/autocorrelation60мс/10мс,60–400Гц, с возможными
ошибками октавы/voicing. Он не является метрикой идентичности диктора.
Человеческое прослушивание оставлено пользователю. Технические несоответствия
и дефект сравнения исправлены, субъективное равенство голоса ещё не подтверждено.

## Воспроизводимость и сохранность

Новые source/build изолированы:
.runtime/llama-qwen-tts-parity-src/-cpu и llama-qwen-tts-corrected-src/-cpu.
Патчи llamacpp-voice-parity.patch / llamacpp-voice-corrected.patch, build scripts
build_voice_parity.ps1 / build_voice_corrected.ps1. Использован прежний переносимый
toolchain без новых загрузок/системных установок. Старые native EXE/WAV/отчёты,
Gemma CPU/Vulkan runtime, PyTorch environment/HFвеса, appDB и приложение сохранены.

Для чистого проекта после прежней подготовки модели/инструментов:

```powershell
pwsh -NoProfile -File ml/tts/build_voice_parity.ps1
.\ml\tts\.venv\Scripts\python.exe ml/tts/trace_voice_parity.py --id python-trace42 --seed 42
.\ml\tts\.venv\Scripts\python.exe ml/tts/run_native_parity.py --mode decode --id native-from-python42 --source python-trace42
.\ml\tts\.venv\Scripts\python.exe ml/tts/run_native_parity.py --mode generate --id native-trace42 --seed 42
.\ml\tts\.venv\Scripts\python.exe ml/tts/trace_voice_parity.py --decode audio-examples/qwen3-tts-voice-parity/native-trace42.codes.i32le --id python-from-native42
pwsh -NoProfile -File ml/tts/build_voice_corrected.ps1
.\ml\tts\.venv\Scripts\python.exe ml/tts/convert_llamacpp.py --part talker --outtype f32 --float32-text-projection --output-dir .models/qwen3-tts-parity-f32
New-Item -ItemType Directory -Force .models/qwen3-tts-parity-embf32 | Out-Null
.\.runtime\llama-b12032\llama-quantize.exe --token-embedding-type f32 .models/qwen3-tts-parity-f32/talker-F32-fp32-fold.gguf .models/qwen3-tts-parity-embf32/talker-Q8_0-embF32.gguf Q8_0 8
.\ml\tts\.venv\Scripts\python.exe ml/tts/run_native_parity.py --mode generate --id native-corrected42 --seed 42 --build llama-qwen-tts-corrected-cpu --talker .models/qwen3-tts-parity-embf32/talker-Q8_0-embF32.gguf
```

Для следующих seed повторяется последняя команда с новым ID/seed; Python контроли
создаются trace_voice_parity.py. Экспорты/исследовательские скрипты отказываются
затирать файлы. Модельные процессы ограничены600с, независимый ASR180с.
Готовые binary/WAV/trace arrays остаются в игнорируемых локальных папках;
метаданные, SHA, патчи и команды записаны в Git.

Скорость не исследовалась: часть диагностики шла параллельно со сборкой/другим
инференсом. Elapsed поля в JSON — только журнал выполнения. Нет Vulkan,
интеграции в приложение или подгонки pitch/seed для совпадения голоса.
