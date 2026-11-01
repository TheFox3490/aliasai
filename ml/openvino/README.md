# Изолированная проба OpenVINO / Gemma4 audio

Это исследовательские скрипты, не backend рабочего приложения.
Результат первой пробы на i7-1355U / 32 ГБ / Iris Xe:
[подробный разбор](../../docs/research/2026-11-01-openvino-gemma-probe.md).
В аудиопробе на CPU текст хуже и задержка выше текущей llama.cpp; GPU-аудиозагрузка
остановлена порогом RAM. Нативный GenAI пока только проверялся на совместимость.

## Подготовка из корня проекта в PowerShell

Нужны Python 3.12.12/uv и Node 24 для read-only копирования WAV из готового отчёта.
Веса, кэши, окружение и результаты остаются в игнорируемых Git каталогах.
Не запускайте тяжёлые модели параллельно: у iGPU общая системная память.

```powershell
uv sync --project ml/openvino --frozen --python 3.12.12
node ml/openvino/prepare_fixture.cjs
$env:HF_HUB_DISABLE_XET = '0'
$env:HF_XET_HIGH_PERFORMANCE = '1'
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/prepare_assets.py
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/openvino-audio-export.log --seconds 900 ml/openvino/export_audio.py
```

`prepare_fixture.cjs` по умолчанию копирует 20 WAV из нашего завершённого
Gemma-off report `187c45a2-2e3c-463c-9b01-8e2c6ca9375c`; другой ID можно передать
первым аргументом. Он открывает SQLite только для чтения, проверяет SHA источников
и сохраняет fixture/pointer в `artifacts/`. Выбранные индексы ниже относятся
именно к нашему исходному отчёту. Эталоны остаются в fixture для анализа,
но в запросы модели не передаются.

При Git Schannel `SEC_E_NO_CREDENTIALS` на этой машине помогли временные настройки
процесса перед `uv sync` (проверка TLS остаётся включена):

```powershell
$env:GIT_CONFIG_COUNT = '1'
$env:GIT_CONFIG_KEY_0 = 'http.sslBackend'
$env:GIT_CONFIG_VALUE_0 = 'openssl'
```

IR требует около 6,54 ГБ загрузки. Дополнительно скачивается только 618-МБ
аудиоподмножество исходного Google checkpoint; экспорт даёт ещё около 1,19 ГБ.
Окружение/дисковые кэши требуют дополнительного места. На этой машине загрузка
весов заняла много минут. `--audio-only` у prepare_assets скачивает/проверяет
только аудиоподмножество. `export_audio.py --structure-only` создаёт отдельный
случайный блок в artifacts: он предназначен только для проверки структуры.

Все 22 файла IR проверяются по закреплённым LFS SHA / Git blob ID и SHA-256.
Для извлечённого аудиоподмножества записан собственный SHA; независимого SHA
байтового диапазона нет. Экспорт заново обновляет `audio-export-lock.json`
и численно сравнивает настоящий обученный блок с PyTorch на двух копиях WAV.
Изменения lock после экспорта нужно рассматривать как новую экспериментальную
идентичность, а не молча сравнивать со старой.

## Повтор пробы

Запускать последовательно. Ограничитель сохраняет журнал и соседний `.guard.json`.
Он оставляет минимум 2 ГиБ доступной RAM и завершает только своё дерево процессов.
Если процесс принудительно остановлен, JSON benchmark может остаться в loading/
running — это незавершённый опыт, а не успешный результат.

```powershell
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/openvino-audio-path.log --seconds 180 ml/openvino/probe_audio_path.py
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/openvino-cpu.log --seconds 600 ml/openvino/benchmark.py --device CPU --indices 15,3,9,17
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/openvino-gpu.log --seconds 600 ml/openvino/benchmark.py --device GPU --indices 15,3,9,17
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/openvino-genai.log --seconds 180 ml/openvino/probe_genai.py
```

Benchmark: только Optimum, без мышления, одинаковый постоянный prompt, seed42,
T1/p0.95/k64/min_p0.05, максимум4096, EOS обязателен. WAV проверяется по SHA,
mono PCM16≤20с, ресемплируется в float32 mono16кГц. Проверяются BOS/аудиопозиции
и настоящий вызов аудиоблока. CPU — 8 потоков/f32 hint/LATENCY; GPU — LATENCY.
`--repeat 2` повторяет выбранные записи в одном процессе, `--indices all`
выбирает весь fixture. Первичный плохой результат не оправдал полный пакет20.

`probe_audio_path.py` проверяет вызов и вставку аудиовекторов через generate,
останавливаясь перед языковым инференсом. Это не распознавание и не его тайминг.
`probe_genai.py` фиксирует ошибку шаблона и сравнивает однотокенные вызовы с/без
аргумента audios. Принятие этого аргумента не означает, что модель слышит WAV.

Для свежего llama.cpp контроля нужны уже подготовленные прежние GGUF/runtime
и сборка Electron-модулей:

```powershell
npm.cmd run build:electron
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/openvino-llama.log --seconds 600 --executor node ml/openvino/benchmark_llama.cjs
.\ml\openvino\.venv\Scripts\python.exe tests/openvino_bound_test.py
```

Контроль использует существующий управляемый движок на копиях WAV и освобождает
его в finally. Новые ответы сохраняются только в artifacts, в SQLite не пишутся.
Библиотеки/веса приложения, интерфейс и пользовательские записи эти скрипты
не обновляют. Разница OpenVINO AWQ IR и Unsloth QAT GGUF не позволяет приписывать
разницу качества или скорости одному лишь runtime.

## Отдельный текстовый бенчмарк

`prepare_text_fixture.py` создаёт синтетические русские входы около 256 и 1024
токенов, уже оформленные официальным шаблоном без мышления. Одни и те же полные
token IDs проверяются против GGUF и OpenVINO tokenizer до любого замера.
Нативный GenAI получает готовую строку с `apply_chat_template=false`, чтобы
не задействовать несовместимый Jinja parser. Ровно один BOS проверяется отдельно.
Аудио, записи, эталоны и рабочая SQLite здесь вообще не используются.

Запускать последовательно, оставляя интервал для завершения предыдущей команды:

```powershell
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/prepare_text_fixture.py --frozen docs/research/2026-11-01-gemma-text-benchmark.json
.\ml\openvino\.venv\Scripts\python.exe ml/prepare_llama_vulkan.py
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/gemma-text-llama.log --seconds 1200 ml/openvino/benchmark_text.py --backend llama --device CPU
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/gemma-text-openvino-cpu.log --seconds 1200 ml/openvino/benchmark_text.py --backend openvino --device CPU
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/gemma-text-openvino-gpu.log --seconds 1200 ml/openvino/benchmark_text.py --backend openvino --device GPU
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/run_bounded.py --log artifacts/gemma-text-llama-vulkan.log --seconds 1800 ml/openvino/benchmark_text.py --backend llama --device VULKAN
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/summarize_text.py --require-vulkan
```

Завершённый baseline и точные синтетические входы сохранены в
[`2026-11-01-gemma-text-benchmark.md`](../../docs/research/2026-11-01-gemma-text-benchmark.md)
и соседнем JSON. Повтор именно этих входов и переносимый экспорт после четырёх запусков:

```powershell
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/prepare_text_fixture.py --frozen docs/research/2026-11-01-gemma-text-benchmark.json
.\ml\openvino\.venv\Scripts\python.exe ml/openvino/summarize_text.py --require-vulkan --export artifacts/gemma-text-portable.json
```

Сначала выполняется prepare, затем четыре backend-команды, затем summarize.
OpenVINO Iris Xe дал8,72/8,78ток/с decode против6,54/5,99у llama.cpp CPU.
OpenVINO CPU —4,64/4,13, зато prefill быстрее CPU llama. Полные условия и
ограничения разницы квантов/устройств приведены в отчёте.
Vulkan llama.cpp на том же GGUF — 9,14/8,82 ток/с, prefill107,09/107,62.
OpenVINO GPU и Vulkan близки по decode; у OpenVINO лучше prefill.

Batch1, greedy, фиксированные128 выходных токенов, ignore_eos=true ради измерения
скорости заданной длины. Это ограниченный по длине тест, не оценка качества
законченного ответа. Для каждого размера сначала один полный прогрев, затем
три измерения с чередованием порядка размеров. Prefix cache отключён; llama
дополнительно проверяет cache_n=0, GenAI получает enable_prefix_caching=false.
Сохранены все сырые метрики и тексты, прогрев не попадает в итоговые медианы.

llama.cpp: CPU или отдельный Vulkan build того же b12032/Unsloth GGUF,
без mmproj, context4096, threads8/threads-batch8, batch2048/ubatch512.
Vulkan: `-ngl all --device Vulkan0 --log-verbosity 4`, устройство выбирается
по обнаруженной Iris Xe; до замера журнал должен подтвердить полный layer offload.
CPU-сборка приложения не заменяется. Runtime Vulkan готовится отдельным
`ml/prepare_llama_vulkan.py`, архив и все EXE/DLL проверяются по SHA.
При добавлении Vulkan к готовому опыту используйте прежний fixture pointer;
команда prepare создала бы новый каталог без прежних трёх результатов.
GenAI: нативный VLMPipeline
(нужен Gemma4 per-layer embedder), LATENCY, max_num_seqs1, batch2048,
dynamic_split_fuse=false, KV cache budget cache_size=1, CPU8/f32hint или GPU.
4096 — общий проверяемый бюджет входа+выхода; GenAI резервирует KV по scheduler,
а не копирует allocation llama.cpp. Прочие kernel/KV defaults принадлежат runtime.

`decodeTps` в обоих случаях — (128−1)/(момент последнего−момент первого токена).
У llama моменты взяты из локального SSE, у GenAI — из сырых native timestamps
(timestamps в установленном Python binding — миллисекунды). TTFT — задержка первого токена.
`prefillEffectiveTps` = входные токены / TTFT: включает подготовку embedding,
prefill и первый токен, это не чистая скорость матричного ядра. Собственные
prompt/decode метрики llama и GenAI тоже сохранены, с их исходными определениями.
JSON `memoryMiB` относится к Python runner; для llama это не память native child.
Raw durations этой версии возвращаются в микросекундах, в отличие от timestamps.
Масштаб проверяется по getter TTFT, decode сверяется с native throughput.
Первый CPU-захват сохранил durations в поле с неточным именем `rawMetricsMs`;
summarizer учитывает реальные единицы, исходные числа не переписываются.
Peak RSS дерева доступен в `.guard.json`. По-прежнему сравниваются два разных
кванта весов, и эти замеры не отделяют их вклад от движка.
