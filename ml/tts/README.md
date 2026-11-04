# Локальная проба Qwen3-TTS 0.6B

Подготовка для интеграции; приложение пока использует NullTts.
Вкладка «Синтез» и автоматическая озвучка диалога ещё не подключены.

Модель: `Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice`, revision
`85e237c12c027371202489a0ec509ded67b5e4b5`, Apache-2.0.
Это локальные веса, не облачная Qwen-Audio-3.0-TTS-Flash.
CustomVoice использует готовые голоса; клонирование требует отдельного Base.
В qwen-tts0.1.1 у0.6B instruct игнорируется: интерфейс не обещает управление
эмоциями инструкцией, несмотря на неоднозначное описание model card.

Окружение отдельно от ASR: Python3.12, qwen-tts0.1.1,
PyTorch/torchaudio2.10.0+cpu, Transformers4.57.3. Полный dependency lock — uv.lock.
Веса и speech tokenizer находятся в .models/qwen3-tts-0.6b-customvoice,
12файлов/2 498 386 873байта; SHA и upstream revision — model-lock.json.

## Подготовка и примеры

Из корня проекта в Windows PowerShell:

```powershell
uv sync --project ml/tts --frozen
.\ml\tts\.venv\Scripts\python.exe ml/tts/prepare.py
npm.cmd run build:electron
node ml/tts/make_examples.cjs
```

prepare.py — единственный этап, скачивающий веса. Повторная подготовка проверяет
совпадение с закреплённым manifest. Worker работает offline, CUDA выключена,
CPU FP32/SDPA, torch interop1,8потоков по умолчанию.
Старые Python/ASR/Gemma окружения и конфиги не меняются.

Примеры сохраняются в **audio-examples/qwen3-tts-0.6b-customvoice/**:
WAV, точный озвученный TXT, results.json с метаданными, README с таблицей замеров
и index.html с локальными плеерами. Первые3файла — компас голосами Aiden/Ryan/Serena,
ещё3 — термопаста, виртуализация и свободный разговор, голос Aiden.
Тексты взяты из сохранённых DeepSeek-ответов в docs/research/2026-11-02-deepseek-comparison.json;
исходный content и sourceResponseId записаны рядом с нормализованным TTS-текстом.
Убираются только emoji и Markdown **, reasoning не читается и не озвучивается.
Remote API не вызывается, пользовательские БД не открываются.
Готовые примеры при повторном запуске не генерируются заново: проверяется SHA WAV.

Готовые голоса не являются русскими носителями: Aiden/Ryan — английские,
Serena — китайский; язык синтеза задан Russian. Послушать акцент/ударения нужно
отдельно, сам успешный вызов не доказывает качество звучания.

Для своего текста (UTF-8 файл):

```powershell
node ml/tts/synthesize.cjs text.txt output.wav aiden
```

CLI сохраняет WAV и output.wav.json, не перезаписывает существующий WAV.
Каждый запуск CLI холодный. Для нескольких запросов без перезагрузки используйте
PythonTtsEngine или make_examples.cjs: один worker на последовательную серию.

## Контракт для будущей интеграции

Типы — shared/tts.ts, не связаны с ASR и текущим NullTts.
Адаптер — electron/tts.cts, **не импортирован main/dialogue**.

```javascript
const {PythonTtsEngine}=require('./dist-electron/electron/tts.cjs');
const engine=new PythonTtsEngine(process.cwd(), 'artifacts/my-tts');
try {
  const result=await engine.synthesize({
    requestId:crypto.randomUUID(), text:'Это компас? Угадал?',
    voice:'aiden', language:'Russian', threads:8, seed:42
  }, {signal:abortController.signal, phase:console.log});
  // result.wav: Uint8Array PCM16 WAV; audioPath, SHA, duration, timings, environment.
} finally { engine.dispose(); }
```

Один активный запрос; параллельный отклоняется. После первого запуска модель
остаётся в памяти. Abort/timeout завершают worker, следующий запрос запускает новый;
dispose закрывает адаптер окончательно. Ошибка валидации отклоняется до запуска.
Фазы loading/synthesizing/saving. Timeout600с для исследовательской CPU-пробы.
ID определяет только basename WAV внутри заданного outputDirectory; произвольного
outputPath в JSONL нет. Файлы создаются эксклюзивно, SHA/формат/длительность
проверяются клиентом перед возвратом. Оборванная генерация без codec EOS не принимается.

Worker протокол: JSONL ready(protocolVersion1), запрос SynthesisRequest,
phase/result/error/fatal. stdout только JSONL, сообщения библиотек уходят в stderr.
Синтез возвращает полный WAV: **streaming пока нет**, TTFA streaming не измеряется.
readyMs — подготовка процесса/проверка файлов/импорты, modelLoadMs — загрузка модели,
synthesisMs — генерация кодов и декодирование waveform, saveMs — запись WAV,
totalMs — полный вызов клиента. RTF=synthesisSeconds/audioSeconds, меньше1 быстрее
воспроизведения. Cold/warm и память worker фиксируются в каждом результате.

Проверки без моделей/скачивания: npm test (tests/tts.test.cjs).
Они проверяют reuse, WAV/SHA/path, отмену, timeout, dispose, busy и ошибки.

Источники: [Qwen](https://github.com/QwenLM/Qwen3-TTS),
[model card](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice).

## Эксперимент с llama.cpp

convert_llamacpp.py — отдельный исследовательский экспорт для b12032,
не интегрированный backend. Talker Q8_0 и predictor/decoder F16/F32 созданы,
но штатный llama-tts пока не запускает этот CustomVoice pipeline.
Причины, точные команды и ресурсы: docs/research/2026-11-02-qwen-tts-gguf.md.
Исходный PyTorch backend остаётся рабочим.

Обновление: CustomVoice исправлен отдельным патчем, расхождение голоса разобрано
в docs/research/2026-11-02-qwen-tts-voice-parity.md. Последовательное сравнение
Python/CPU/Vulkan и английские названия — в
docs/research/2026-11-02-qwen-tts-performance.md.
Плеер: audio-examples/comparison/index.html.
Изолированный пакет для новых опытов:
.runtime/llama-qwen-tts-corrected-release-ggml/bin/llama-tts.exe.
Подготовка: build_voice_vulkan.ps1, затем prepare_vulkan_bundle.ps1;
команды измерений/ограничения описаны в отчёте. В приложение не подключено.

Отдельная экспериментальная CPU-сборка с патчем уже получила одну проверенную
фразу Aiden. Отчёт — docs/research/2026-11-02-qwen-tts-native-cpu.md,
аудио — audio-examples/comparison/index.html.
Воспроизведение: prepare_native_toolchain.ps1 → build_native_cpu.ps1 →
probe_native_cpu.py --id <новый-ID>. Системные инструменты не устанавливаются,
рабочий runtime не заменяется. Подробности/ограничения/команды указаны в отчёте.

## Расхождение Aiden и исправленная исследовательская версия

Новые пары для прослушивания: audio-examples/comparison/index.html.
Причины/контроли/исправления: docs/research/2026-11-02-qwen-tts-voice-parity.md.
Старый matched Python42 содержал CRLF из TXT; его нельзя сравнивать с native42
как побитово одинаковый текст. CLI теперь обрезает внешние пробелы/переводы строк,
нормализует CRLF/CR и сохраняет raw/effective text+SHA в sidecar.
Внутренние переводы строки сохраняются; worker/приложение не менялись.

Отдельные build_voice_corrected.ps1 / llamacpp-voice-corrected.patch исправляют
игнорирование predictor temperature0.9 и GELU. Новый GGUF для прослушивания
сохраняет embedding table в F32 при Q8 остальных матриц; старые веса не заменены.
SHA/quantize-команды — voice-parity-model-lock.json. Конвертер поддерживает
opt-in --float32-text-projection / --outtype / --output-dir для этих контролей.
Три/шесть seed, F0 и ASR не доказывают идентичность тембра: требуется прослушивание.

## RTX и числа: дополнение к сравнению с OmniVoice

Две исходные фразы из `number-probes.json`, без нормализации текста, озвучены
голосом Aiden/Russian/seed42 в исправленном Vulkan и официальном Python FP32.
Четыре новых WAV: `audio-examples/qwen3-tts-number-probes-20261103`.
Общий плеер: `audio-examples/comparison/index.html`, секции RTX и чисел.
Обе ASR под спойлерами. Подробности/ограничения/флаги ошибок:
`docs/research/2026-11-03-qwen-tts-number-probes.md`.

Последовательно, без параллельного инференса:

```powershell
./ml/tts/run_number_probes.ps1
./.venv/Scripts/python.exe ml/tts/check_number_probes.py
./ml/tts/.venv/Scripts/python.exe ml/tts/summarize_number_probes.py
./ml/tts/.venv/Scripts/python.exe ml/omnivoice-tts/summarize.py
```

Runner проверяет старые SHA/исходные фразы и пропускает готовые WAV только
при совпадении метаданных/хешей. Native — отдельный процесс на запрос,
Python — resident worker; RTF исключает загрузку, wall-время сохранено отдельно.
Старые записи не заменяются. Приложение не менялось; выбор TTS ещё открыт.

## Qwen3-TTS1.7B: отдельная проверка качества

По просьбе пользователя старшая CustomVoice проверяется раньше CosyVoice и других
кандидатов. Пользователь после числовых/RTX проб предпочёл OmniVoice обеим
реализациям0.6B. Эта серия проверяет, помогает ли размер1.7B на тех же текстах.

Официальные веса закреплены в `model-1.7b-lock.json`, отдельная папка
`.models/qwen3-tts-1.7b-customvoice`. Прежние0.6B/OmniVoice не заменяются.
Пакеты прежние из `uv.lock`, отдельная установка библиотек не требуется.
CPU FP32/SDPA, Aiden/Russian/8threads; те же defaults checkpoint,
`max_new_tokens=1024`, без instruct/подготовки чисел. RTX/числа seed42 и43,
компас/iPhone seed42: все6 попыток сохраняются. Сравнение двух seed не даёт
статистически надёжной частоты ошибок.

```powershell
./ml/tts/.venv/Scripts/python.exe ml/tts/prepare_1_7b_comparison.py
./ml/tts/.venv/Scripts/python.exe ml/tts/prepare.py --model-size 1.7b
node ml/tts/benchmark_1_7b.cjs
./.venv/Scripts/python.exe ml/tts/check_number_probes.py --output-dir audio-examples/qwen3-tts-1.7b-20261103 --sample-glob 'python-1.7b-*.json'
./ml/tts/.venv/Scripts/python.exe ml/tts/summarize_1_7b.py
./ml/tts/.venv/Scripts/python.exe ml/omnivoice-tts/summarize.py
```

ASR запускается после завершения всей TTS-серии. Runner использует существующий
PythonTtsEngine с отдельным запуском worker и20-минутным timeout на запрос;
worker принимает явный `--repository`1.7B, default остаётся0.6B. Приложение
не переключается и не импортирует этот стенд. Контролируются EOS, WAV/SHA,
модельный lock/точный текст. Существующие результаты не перезаписываются.

Новые WAV/JSON/TXT/ASR: `audio-examples/qwen3-tts-1.7b-20261103`.
Плеер там же `index.html`:1.7B рядом с прежними0.6B Python и OmniVoice.
Общий OmniVoice-плеер также дополняется. Отчёт:
`docs/research/2026-11-03-qwen-tts-1.7b.md`/`.json`.
Native/GGUF/Vulkan1.7B здесь не измеряется; скорость CPU не выдаётся за предел
возможной оптимизации. Исторические замеры0.6B/Omni записаны при другом фоне ПК.

Общий актуальный плеер: `audio-examples/comparison/index.html`. Отдельные HTML-страницы удалены; старые отчёты сохранены как снимки предыдущих экспериментов. Заполнение единого набора и актуальная сводка: `ml/tts-gallery/README.md`.
