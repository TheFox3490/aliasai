# Текстовая Gemma4 E4B: llama.cpp CPU против OpenVINO CPU и Iris Xe

Дата: 1 ноября 2026. Core i7-1355U, 31,63 ГиБ RAM, Intel Iris Xe, Windows.
Это отдельный текстовый тест, без WAV, ASR, эталонов и пользовательской SQLite.
Intel GPU driver: 31.0.101.5333, дата драйвера 21 февраля 2024;
OpenVINO определяет архитектуру GPU как vendor0x8086 / v12.3.0.

В проверенных конфигурациях OpenVINO на **CPU** быстрее обрабатывает вход,
но генерирует токены примерно на 30% медленнее llama.cpp CPU. На **Iris Xe**
OpenVINO даёт практический выигрыш: генерация быстрее llama.cpp CPU в 1,33–1,47
раза, обработка входа до первого токена — примерно в 5,76–5,89 раза.
Это сравнение доступных конфигураций, не одинакового кванта на одинаковом устройстве.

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
  Всего24вызова:6прогревочных и18измеряемых. Тяжёлые процессы работали последовательно.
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
| 256 | OpenVINO CPU | 30,96 | 8,27 | 4,64 | 35,74 |
| 256 | OpenVINO Iris Xe | 134,29 | 1,91 | 8,72 | 16,48 |
| 1025 | llama.cpp CPU | 22,49 | 45,58 | 5,99 | 66,79 |
| 1025 | OpenVINO CPU | 33,83 | 30,29 | 4,13 | 64,75 |
| 1025 | OpenVINO Iris Xe | 129,47 | 7,92 | 8,78 | 22,33 |

Диапазоны decode min–max, n=3:

| Конфигурация | Вход256 | Вход1025 |
| --- | ---: | ---: |
| llama.cpp CPU | 6,34–6,59 | 5,37–6,27 |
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

Для ориентира внутренние prompt timings тоже близки к общей оценке:
llama22,80/22,49ток/с; первый native infer OpenVINO CPU31,04/33,91,
GPU136,91/131,06ток/с. Это собственные внутренние интервалы движков,
а не более строгое измерение одного и того же ядра.

## Конфигурации и ограничения сравнения

**llama.cpp CPU:** прежний официальный b12032/dde879bc4, Unsloth
gemma-4-E4B-it-qat UD-Q4_K_XL, revision
`8c5a9e4fd5482e2be20fe0bf013b4c262a8f4265`. CPU8threads/8threads-batch,
logical batch2048, physical microbatch512, ngl0, parallel1. mmproj не загружается;
`/props` подтвердил vision/video/audio=false. Прочие kernel/KV defaults сохранены.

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
- GPU-выигрыш — относительно нашей **CPU-сборки llama.cpp**. llama.cpp Vulkan
  на Iris Xe здесь не проверялся. CPU OpenVINO и GPU OpenVINO используют один IR,
  но разные аппаратные kernels/precision defaults.
- Входы синтетические, один сценарий, два размера, три повтора. Частоты, лимиты
  мощности и фоновые приложения не фиксировались лабораторно. Это практический
  baseline текущего ноутбука, не максимальная скорость каждого runtime.
- Тексты проверены на осмысленность, но качество не оценивалось отдельным тестом.
  Выходы разных стеков не идентичны, даже при greedy; вычислительная длина128
  зафиксирована во всех измерениях. У GPU короткий ответ немного различался
  между проходами, что не меняет число фактически сгенерированных токенов.
- К аудио-ASR эти числа не относятся. Они не отменяют результаты предыдущей
  [аудиопробы](2026-11-01-openvino-gemma-probe.md).

## Загрузка и память

| Конфигурация | Наблюдавшаяся загрузка/компиляция, с | Peak RSS дерева, ГиБ |
| --- | ---: | ---: |
| llama.cpp CPU | 3,59 | 5,36 |
| OpenVINO CPU | 15,35 | 10,38 |
| OpenVINO Iris Xe | 82,01 | 10,51 |

Это старт данных процессов при уже проверенных файлах и новых text-cache каталогах
OpenVINO, не гарантированное время с холодного диска или при готовом compiled cache.
Загрузка/компиляция исключена из таблицы ток/с. Guard семплировал сумму RSS
собственного дерева, не выделенную память только весов; Python+native child
включены для llama. Само поле memoryMiB в raw JSON измеряет только Python runner,
поэтому сравнивать его30MiB у llama с GenAI было бы ошибкой.

Все три запуска завершились без RAM/time stop, доступной RAM оставалось минимум
10,84/5,99/5,71ГиБ соответственно. У Iris Xe общий RAM, не отдельная VRAM.
Intel compiler оставил диагностический `igc_check` dump, но загрузка и все8
GPU-запросов успешно завершились; dump сохранён в artifacts, не считается падением.

## Проверки и повтор

Код и команды: [ml/openvino/README.md](../../ml/openvino/README.md#отдельный-текстовый-бенчмарк).
Для точного повтора используйте `prepare_text_fixture.py --frozen` с JSON этого
отчёта; проверяются prompt SHA, HF token IDs, BOS и фактические длины.
Никаких новых весов для этого этапа не скачивалось.

Модель/runtime проверялись по закреплённым SHA. Все24запроса дали нужные256/1025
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
`llama-server.log`, `gpu-kernel-errors.txt`. Журналы/guardJSON:
`artifacts/gemma-text-{llama,openvino-cpu,openvino-gpu}.*`.
Все экспериментальные процессы освобождены; приложение и пользовательские данные
не изменялись. Итоговые числа и синтетические входы сохранены в Git.

Определения и API сверены с первичными источниками:
[GenAI metrics](https://openvinotoolkit.github.io/openvino.genai/docs/guides/performance-metrics/),
[версионный PerfMetrics](https://github.com/openvinotoolkit/openvino.genai/blob/2026.4.1.0/src/cpp/include/openvino/genai/perf_metrics.hpp),
[SchedulerConfig](https://github.com/openvinotoolkit/openvino.genai/blob/2026.4.1.0/src/cpp/include/openvino/genai/scheduler_config.hpp),
[llama-server b12032](https://github.com/ggml-org/llama.cpp/blob/b12032/tools/server/README.md).
