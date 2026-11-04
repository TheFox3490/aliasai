# OmniVoice: отдельная локальная проверка

Официальный Python CPU FP32 и portable audio.cpp Vulkan на Intel Iris Xe.
Эксперимент не подключает TTS к приложению. MOSS больше не исследуется;
используются только прежние замороженные текстовые пробы и контрольные файлы.

```powershell
git clone https://github.com/k2-fsa/OmniVoice.git .runtime/omnivoice-source
git -C .runtime/omnivoice-source checkout 08be0b4ccbac3e13e374e86fbfead4b4cac343e2
uv sync --project ml/omnivoice-tts --frozen --python 3.12 --link-mode copy
.\ml\omnivoice-tts\.venv\Scripts\python.exe ml/omnivoice-tts/prepare.py
.\ml\omnivoice-tts\.venv\Scripts\python.exe ml/omnivoice-tts/prepare_native.py
.\ml\omnivoice-tts\.venv\Scripts\python.exe ml/omnivoice-tts/preservation.py
.\ml\omnivoice-tts\.venv\Scripts\python.exe ml/omnivoice-tts/benchmark.py --threads 4 --case short
.\ml\omnivoice-tts\probe_native.ps1 -Profile F32
.\ml\omnivoice-tts\probe_native.ps1 -Profile F16FA
.\ml\omnivoice-tts\run.ps1 -Mode All
.\.venv\Scripts\python.exe ml/omnivoice-tts/check_audio.py
.\.venv\Scripts\python.exe ml/omnivoice-tts/diagnose_whisper.py
.\ml\omnivoice-tts\.venv\Scripts\python.exe ml/omnivoice-tts/preservation.py --verify
.\ml\omnivoice-tts\.venv\Scripts\python.exe ml/omnivoice-tts/summarize.py
```

Это продолжение уже выполненных опытов: требуются сохранённые Qwen/Silero/MOSS
WAV, их отчёты, снимок preservation и корневое окружение с GigaAM/Whisper.
Повторный `preservation.py` запускайте только с `--verify`, снимок не затирается.
Модели/код/версии и SHA закреплены в `model-lock.json`, portable-движок и все
его файлы — в `native-lock.json`; зависимости окружения — в `uv.lock`.
При существующей папке исходников не клонируйте поверх неё: сначала проверьте
revision и чистоту рабочего дерева. Известный commit audio.cpp v0.9.3:
`41c1f8ffa0d13a1b7e366e30ea5fe5ab8d169d48` (`--version`), archive SHA проверяется
по опубликованному GitHub release digest. Сборка C++/SDK/системные установки
для этого опыта не требуются.

Python-контроль медленный: 160.66 с синтеза на 3.84 с речи. Поэтому полная
Python CPU матрица не запускалась. Остальные основные WAV — Vulkan, исходные
SafeTensors с преобразованием только generator storage в F16 при загрузке,
codec native precision, штатный opt-in `omnivoice.perf_mode=flash_attention`.
Квантизации Q8 и перезаписи исходных весов нет. Результаты 32,16,8 шагов
помечены отдельно; меньше шагов меняет качество, не только скорость.

Образец голоса — прежний **синтетический** русский Qwen Aiden python-short
с известным текстом, SHA проверяется. Записи людей не используются. Режим auto
идёт без образца. Встроенная ASR OmniVoice отключена, текст референса передаётся
явно; дополнительные модели/облачные API для этого не загружаются.

В главных тестах передаётся исходный текст. Отдельные `normalized` пробы
применяют официальную `omnivoice.utils.text.normalize_text(...,'ru')` перед
вызовом C++: bare digit sequences через num2words. Это **не LLM**. Функция
не обеспечивает контекстное склонение, корректное чтение дробей/времени и
семантику названий моделей; фактические строки сохранены в метаданных и плеере.

Штатные preprocessing/postprocessing OmniVoice оставлены включёнными:
обработка пауз референса, RMS, чистка длинной тишины, fades и edge padding.
Дополнительных изменений pitch/темпа/громкости нет. Native и Python имеют
разные RNG/арифметику; совпадение seed не доказывает акустическую эквивалентность.

Python наблюдает число forward-шагов и отсутствие audio mask в финальных
токенах. Native проверяет `omnivoice.generator.decode_steps` в полном логе
каждого запроса. **Здесь нет EOS-остановки по концу текста**: длина аудио
оценивается заранее. Полные шаги/валидный WAV не гарантируют озвучку всех слов.

Native запускается resident batch через `--request-sequence`; request wall
исключает загрузку модели и CLI-сохранение WAV. Полное время batch сохранено
отдельно. Два первичных standalone probe (`artifacts/omnivoice-vulkan-*.log/.wav`)
показываются отдельно, их CLI wall включает загрузку. Первичный F32 probe
пересёкся с checkout исходников на диске; основная матрица последовательная.
Одновременных ASR/других модельных тестов агента нет. Разброс времени у
побитово одинакового short большой, фон/частоты/температуры не фиксировались.

Нативная выдача incremental audio/TTFA в динамиках не измерялась. Официальный
Python возвращает готовую запись после диффузии; audio.cpp поддерживает
псевдостриминг по текстовым чанкам, который здесь не проверялся.

Готовые WAV/JSON не перезаписываются; повтор сверяет параметры и SHA.
Батчи сохраняют уникальные request/log/manifest. При прерывании native могут
остаться WAV без JSON; не перезапускайте поверх них — восстановите записи
из оригинального batch log/manifest, либо используйте новый идентификатор опыта.
Таймаут одного native batch — 1800 секунд, Python-процесса — 1800 секунд.

Плеер: `audio-examples/comparison/index.html` (название папки историческое,
основные примеры теперь CPU/Vulkan). Отчёт:
`docs/research/2026-11-03-omnivoice-local-tts.md/.json`.
ASR не оценивает естественность, акцент, тембр и английское произношение.

Код OmniVoice — Apache-2.0, основные веса — CC-BY-NC по model card,
audio tokenizer имеет сохранённый отдельный Boson Higgs Audio 2 license.
Этап исследовательский; модель пока не выбрана для продукта.

Общий актуальный плеер: `audio-examples/comparison/index.html`. Отдельные HTML-страницы удалены; старые отчёты сохранены как снимки предыдущих экспериментов. Заполнение единого набора и актуальная сводка: `ml/tts-gallery/README.md`.
