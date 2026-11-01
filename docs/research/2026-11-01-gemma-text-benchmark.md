# Текстовая Gemma4 E4B: llama.cpp CPU/Vulkan и OpenVINO CPU/Iris Xe

Дата: 1 ноября 2026. Core i7-1355U, 31,63 ГиБ RAM, Intel Iris Xe, Windows.
Это отдельный текстовый тест, без WAV, ASR, эталонов и пользовательской SQLite.
Intel GPU driver: 31.0.101.5333, дата драйвера 21 февраля 2024;
OpenVINO определяет архитектуру GPU как vendor0x8086 / v12.3.0.

В проверенных конфигурациях OpenVINO на **CPU** быстрее обрабатывает вход,
но генерирует токены примерно на 30% медленнее llama.cpp CPU. На **Iris Xe**
llama.cpp Vulkan и OpenVINO близки по генерации: 9,14/8,82 против 8,72/8,78 ток/с
для двух размеров входа. OpenVINO быстрее обрабатывает вход в 1,20–1,25 раза.
На длинном входе у Vulkan диапазон decode пересекается с OpenVINO; надёжного
победителя по генерации по трём повторам нет.

CPU и Vulkan llama.cpp используют **одинаковый GGUF и один build b12032**.
У OpenVINO другой квант, поэтому междвижковый результат относится к конфигурациям
целиком. Vulkan добавлен отдельным проходом в тот же день; прежние три baseline
сохранены без повторного запуска.

Переносимые числа, полный текст двух синтетических промптов, их SHA и token IDs
сохранены в [JSON](2026-11-01-gemma-text-benchmark.json), чтобы повторить опыт
после обновления движков. Сырые ответы и метрики остаются локально в artifacts.

## Методика

- Два синтетических русских входа: **256 и 1025 токенов**. Длинный вход близок
  к целевым1024, фактическая длина проверена и используется во всех вычислениях.
  Запрос — подробное руководство по голосовому приложению с исходными заметками.
- Официальный HF-шаблон с `enable_thinking=false` применён заранее. Полные
  token IDs совпали с GGUF и native OpenVINO tokenizer. Ровно один BOS.
  llama получает готовые IDs через `/completion`; GenAI — готовую строку,
  `apply_chat_template=false`. Несовместимый native Jinja parser не используется.
- Batch1, greedy, repetition penalty1, фиксированные **128 выходных токенов**,
  ignore_eos=true. Это тест скорости заданной длины, не законченных ответов.
- На каждой конфигурации один полный прогрев для каждого размера, затем
  **три измерения на размер**. Порядок short/long чередуется между повторами.
  Всего 32 вызова: 8 прогревочных и 24 измеряемых. Тяжёлые процессы работали последовательно.
- Prefix cache выключен: у llama cache_prompt=false и cache_n=0 проверяется
  для каждого ответа; у GenAI enable_prefix_caching=false в SchedulerConfig.
- Общий бюджет вход+выход4096. llama выделяет context4096; GenAI использует
  KV budget cache_size=1, оба фактических входа с128выходными в него поместились.
  Это не проверка длинного контекста65536 и не изменение production-настройки.

Основные метрики:

1. **TTFT** — задержка до первого сгенерированного токена.
2. **Prefill effective** — входные токены / TTFT. Включает embedding, обработку
   промпта и получение первого токена, не является чистым матричным ядром.
3. **Decode** — (128−1)/(время последнего−время первого токена). Первый токен
   относится к prefill, поэтому не включён в числитель decode.
4. **Полный ответ128** — wall time запроса после загрузки модели.

У llama первые/последние токены наблюдались через локальный SSE по raw token IDs,
включая токены с пустым видимым текстом. У GenAI использованы native timestamps;
результат сверяется с `get_throughput()`. HTTP даёт небольшой дополнительный
расход llama; на секундных задержках он мал. Собственные prompt/decode timings
движков тоже сохранены, но их определения не смешиваются с общей формулой.

## Основные результаты

Медиана трёх измерений после прогрева:

| Вход, токенов | Конфигурация | Prefill effective, ток/с | TTFT, с | Decode, ток/с | Полный ответ128, с |
| ---: | --- | ---: | ---: | ---: | ---: |
| 256 | llama.cpp CPU | 22,79 | 11,24 | 6,54 | 30,95 |
| 256 | llama.cpp Vulkan / Iris Xe | 107,09 | 2,39 | 9,14 | 16,24 |
| 256 | OpenVINO CPU | 30,96 | 8,27 | 4,64 | 35,74 |
| 256 | OpenVINO Iris Xe | 134,29 | 1,91 | 8,72 | 16,48 |
| 1025 | llama.cpp CPU | 22,49 | 45,58 | 5,99 | 66,79 |
| 1025 | llama.cpp Vulkan / Iris Xe | 107,62 | 9,52 | 8,82 | 25,10 |
| 1025 | OpenVINO CPU | 33,83 | 30,29 | 4,13 | 64,75 |
| 1025 | OpenVINO Iris Xe | 129,47 | 7,92 | 8,78 | 22,33 |

Диапазоны decode min–max, n=3:

| Конфигурация | Вход256 | Вход1025 |
| --- | ---: | ---: |
| llama.cpp CPU | 6,34–6,59 | 5,37–6,27 |
| llama.cpp Vulkan / Iris Xe | 8,95–9,48 | 8,15–9,19 |
| OpenVINO CPU | 4,48–4,76 | 3,52–4,50 |
| OpenVINO Iris Xe | 8,67–8,79 | 8,76–8,82 |

OpenVINO CPU: prefill effective быстрее llama в1,36/1,50раза, decode составляет
около0,71/0,69его скорости. Для256входных полный ответ128получился на15,5%дольше;
для1025входных — примерно на3,1%короче. Медианы TTFT и decode берутся отдельно,
поэтому не обязаны точно складываться в медиану общего времени.

Iris Xe против llama CPU: decode быстрее в1,33/1,47раза, а полный ответ128 —
примерно в1,88/2,99раза за счёт особенно сильного выигрыша на входе.
На тех же IR-весах OpenVINO GPU быстрее OpenVINO CPU по decode в1,88/2,12раза.
Таким образом, для короткого текстового ответа выигрыш TTFT может быть важнее,
чем разница чистого decode. Другие размеры входа/выхода здесь не измерены.

**Vulkan против CPU llama.cpp на тех же весах:** prefill effective быстрее
в 4,70/4,79 раза, decode — в 1,40/1,47 раза. Полный ответ128 занимает
16,24/25,10 с вместо 30,95/66,79 с. Это более чистое сравнение backend,
хотя аппаратные kernels и размещение памяти различаются.

**Два GPU-варианта:** Vulkan быстрее по медиане decode на 4,9% для256входных
и лишь на0,5% для1025. На длинном входе разброс заметно больше этой разницы.
Prefill у OpenVINO лучше: 134,29/129,47 против 107,09/107,62 ток/с.
Полный короткий ответ128 почти равен (16,48 против 16,24 с), длинный у OpenVINO
быстрее (22,33 против 25,10 с). Одного победителя для любой длины запроса нет.

Для ориентира внутренние prompt timings тоже близки к общей оценке:
llama22,80/22,49ток/с; первый native infer OpenVINO CPU31,04/33,91,
GPU136,91/131,06ток/с. Это собственные внутренние интервалы движков,
а не более строгое измерение одного и того же ядра.
Внутренний prompt throughput Vulkan — 108,86/107,82 ток/с.

## Конфигурации и ограничения сравнения

**llama.cpp CPU:** прежний официальный b12032/dde879bc4, Unsloth
gemma-4-E4B-it-qat UD-Q4_K_XL, revision
`8c5a9e4fd5482e2be20fe0bf013b4c262a8f4265`. CPU8threads/8threads-batch,
logical batch2048, physical microbatch512, ngl0, parallel1. mmproj не загружается;
`/props` подтвердил vision/video/audio=false. Прочие kernel/KV defaults сохранены.

**llama.cpp Vulkan:** официальный Windows x64 Vulkan runtime того же b12032 /
dde879bc4, отдельная `.runtime/llama-b12032-vulkan`. Архив 37 523 450 байт,
SHA-256 `19a8bbf269fa683ae7bc04f886c9c2a93e0655c2606f37d2b60069bf9e8bcc32`
сверен с опубликованным digest GitHub. 52 EXE/DLL закреплены в
`ml/llama-vulkan-runtime-lock.json`. Веса те же, новые веса не скачивались.
Настройки как у CPU llama, кроме `-ngl all --device Vulkan0 --log-verbosity 4`.
Trace нужен для подтверждения offload; модель/контекст/выходная длина прежние.

Устройство обнаружено как Intel Iris Xe. Runtime подтвердил **43/43 слоя на GPU**,
Vulkan0 model buffer2493,31MiB, CPU model buffer1512MiB и Vulkan_Host360MiB.
То есть полный layer offload не означает отсутствие CPU-буферов/операций.
KV-буферы Vulkan —64+40MiB. `/props`: b12032-dde879bc4, context4096,
vision/video/audio=false. Проверка размещения выполнялась до прогрева.

**OpenVINO:** 2026.4.1, native GenAI2026.4.1.0 build3408-ab01d1771e4,
`OpenVINO/gemma-4-E4B-it-int4-ov`, revision
`9e0659b961752791d2d1325ddb1edf35057c3d2d`. AWQ INT4 asymmetric/group64/ratio1,
калибровка textvqa. Использован VLMPipeline для Gemma4 per-layer embedder,
только текст. Transformers/Optimum не участвуют в генерации этого теста.
Они нужны лишь при отдельной подготовке HF-шаблона/токенов.

CPU: LATENCY,8threads,1stream,f32precision hint. GPU: LATENCY, устройство
`Intel(R) Iris(R) Xe Graphics (iGPU)`. Scheduler: max_num_seqs1,
max_num_batched_tokens2048, dynamic_split_fuse=false, cache_size1,
prefix caching/sparse attention/cache eviction=false. Остальные kernel/KV
defaults принадлежат runtime; распределение внутренних batch и cache не идентично llama.

Ограничения:

- Это **разные веса/кванты**: Unsloth QAT GGUF и OpenVINO AWQ IR. Нельзя приписать
  всю разницу движку или сказать, что OpenVINO быстрее на тех же самых весах.
- GPU-выигрыш относительно CPU теперь проверен у обоих движков. CPU/Vulkan llama
  используют один GGUF; CPU/GPU OpenVINO — один IR. Между движками кванты различаются,
  также различаются kernels/precision defaults и внутренний microbatch/KV.
- Входы синтетические, один сценарий, два размера, три повтора. Частоты, лимиты
  мощности и фоновые приложения не фиксировались лабораторно. Это практический
  baseline текущего ноутбука, не максимальная скорость каждого runtime.
- Тексты проверены на осмысленность, но качество не оценивалось отдельным тестом.
  Выходы разных стеков не идентичны, даже при greedy; вычислительная длина128
  зафиксирована во всех измерениях. У GPU короткий ответ немного различался
  между проходами, что не меняет число фактически сгенерированных токенов.
  Даже на одном GGUF короткие ответы CPU и Vulkan немного различались;
  длинный ответ совпал. Качество Vulkan не оценивалось отдельно.
- К аудио-ASR эти числа не относятся. Они не отменяют результаты предыдущей
  [аудиопробы](2026-11-01-openvino-gemma-probe.md).

## Загрузка и память

| Конфигурация | Наблюдавшаяся загрузка/компиляция, с | Peak RSS дерева, ГиБ |
| --- | ---: | ---: |
| llama.cpp CPU | 3,59 | 5,36 |
| llama.cpp Vulkan / Iris Xe | 17,29 | 5,00 |
| OpenVINO CPU | 15,35 | 10,38 |
| OpenVINO Iris Xe | 82,01 | 10,51 |

Это старт данных процессов при уже проверенных файлах и новых text-cache каталогах
OpenVINO, не гарантированное время с холодного диска или при готовом compiled cache.
Загрузка/компиляция исключена из таблицы ток/с. Guard семплировал сумму RSS
собственного дерева, не выделенную память только весов; Python+native child
включены для llama. Само поле memoryMiB в raw JSON измеряет только Python runner,
поэтому сравнивать его30MiB у llama с GenAI было бы ошибкой.
RSS дерева не измеряет все отдельные driver/shared GPU allocations; по этой
таблице нельзя приравнивать RSS к полному расходу RAM/VRAM. Кэш Vulkan-драйвера
не очищался, повторный старт может отличаться.

Все четыре запуска завершились без RAM/time stop, доступной RAM оставалось минимум
10,84/12,01/5,99/5,71ГиБ соответственно. У Iris Xe общий RAM, не отдельная VRAM.
Intel compiler оставил диагностический `igc_check` dump, но загрузка и все8
GPU-запросов успешно завершились; dump сохранён в artifacts, не считается падением.

## Проверки и повтор

Код и команды: [ml/openvino/README.md](../../ml/openvino/README.md#отдельный-текстовый-бенчмарк).
Для точного повтора используйте `prepare_text_fixture.py --frozen` с JSON этого
отчёта; проверяются prompt SHA, HF token IDs, BOS и фактические длины.
Никаких новых весов для этого этапа не скачивалось.

Модель/runtime проверялись по закреплённым SHA. Все32запроса дали нужные256/1025
входных и128выходных токенов. Прогрев исключён, незавершённая попытка настройки
cache_size с дробным значением исключена (установленный binding принимает integer).
Проведена сверка единиц: timestamps GenAI возвращаются в ms, raw durations — в µs,
готовые getters — в ms. CPU-capture содержит legacy-имя rawMetricsMs для durations,
но исходные значения не менялись, summarizer нормализует их через getter TTFT.
Выведенный по timestamps decode совпал с native get_throughput().

Сырые файлы: `artifacts/gemma-text-bench-1793540415018501000/`:
`fixture.json`, `text-llama-cpu-1793540426522924000.json`,
`text-openvino-cpu-1793540876017354400.json`,
`text-openvino-gpu-1793541316331307100.json`, `summary.json`,
`text-llama-vulkan-1793543122971038600.json`,
`llama-server.log`, `llama-server-vulkan.log`, `gpu-kernel-errors.txt`. Журналы/guardJSON:
`artifacts/gemma-text-{llama,openvino-cpu,openvino-gpu}.*`.
Vulkan: `artifacts/gemma-text-llama-vulkan.*`. Portable JSON теперь schema v2,
содержит четыре конфигурации и восемь строк метрик; исходный v1 есть в Git e5993f7.
Все экспериментальные процессы освобождены; приложение и пользовательские данные
не изменялись. Итоговые числа и синтетические входы сохранены в Git.

Определения и API сверены с первичными источниками:
[GenAI metrics](https://openvinotoolkit.github.io/openvino.genai/docs/guides/performance-metrics/),
[версионный PerfMetrics](https://github.com/openvinotoolkit/openvino.genai/blob/2026.4.1.0/src/cpp/include/openvino/genai/perf_metrics.hpp),
[SchedulerConfig](https://github.com/openvinotoolkit/openvino.genai/blob/2026.4.1.0/src/cpp/include/openvino/genai/scheduler_config.hpp),
[llama-server b12032](https://github.com/ggml-org/llama.cpp/blob/b12032/tools/server/README.md).
Официальный [release b12032 с Vulkan asset](https://github.com/ggml-org/llama.cpp/releases/tag/b12032).
