# CosyVoice3: изолированный CPU/Vulkan опыт

Кандидат после Qwen0.6B/1.7B, Silero, MOSS и OmniVoice. Пользователь предпочёл
качество OmniVoice, но считает его задержку неприемлемой. Поручил продолжить
проверку кандидатов; автоматического отсечения только по скорости не вводим.
Это исследование, без подключения к чату/вкладке «Синтез».

Используется прежний audio.cpp v0.9.3 Vulkan на Windows, без локальной сборки,
обновления установленных библиотек или замены других моделей. GGUF от uploader
audio-cpp/audio.cpp-gguf закреплён ревизией/SHA в model-q8_0-lock.json
(и model-f32-lock.json, если выполнен отдельный контроль). Это сторонняя
конверсия CosyVoice3, не измерение официального Python. Пакет содержит все
нейросетевые компоненты и встроенные конфигурации/токенизатор.

## Подготовка

Используется существующий `ml/tts/.venv` (Python3.12, requests/numpy и прочие
пакеты закреплены в `ml/tts/uv.lock`), root ASR `.venv` остаётся прежней.

```powershell
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/preservation.py
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/prepare.py --parallel-download
```

Обычный загрузчик — curl с продолжением; при медленном соединении optional
`--parallel-download` докачивает четыре HTTP Range-потока по64МиБ. После сборки
всегда проверяется полный pinned LFS SHA/размер. Промежуточные части сохраняются
для повтора. Веса/случайная подмена содержимого по `main` не допускаются.
Q8_0 пакет2257658336байт; optional F32 пакет6995036864байта:

```powershell
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/prepare.py --precision f32 --parallel-download
```

## Последовательные пробы

```powershell
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/benchmark.py --backend vulkan --case short --timeout 900
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/benchmark.py --backend vulkan
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/prepare_cpu_runtime.py
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/benchmark.py --backend cpu --cpu-portable --case short --timeout 600
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/benchmark.py --backend vulkan --case hardware numbers --seed 43
```

Никаких параллельных TTS/ASR во время измерения. Первый короткий smoke сохраняется,
следующий проход пропускает его по SHA и продолжает оставшиеся фразы. Каждое
новое подмножество — отдельный resident batch, первая ссылка на референс cold.
Для отдельного F32 контроля используется `--precision f32 --case short hardware numbers`.
Изменение `--steps`, `--seed`, `--tag` даёт новый явно подписанный набор файлов.
Готовые WAV/логи не перезаписываются, незавершённые batch сохраняют диагностику.
CPU-путь исходного Vulkan EXE завершился0xc000001d до синтеза (несовместимая
инструкция). Установлена отдельная publisher cpu-portable ZIP, SHA/250файлов
в native-cpu-lock.json; старый runtime не менялся. Это совместимый CPU профиль,
не локально оптимизированная под i7 сборка. Короткий CPU контроль занял284.242с
на3.56с аудио; после него оставшиеся6запросов CPU отменены явно, не выдаются
за полную матрицу. Причина/граница в cpu-cutoff.json, ранний SIGILL и остановка
batch сохранены отдельно в execution/log. Для RTX/чисел добавлен seed43.

Набор cases.json: исходные компас, RTX, числа/3,14, iPhone/GitHub/TypeScript,
два прежних финальных ответа DeepSeek Docker/игры и повтор компаса.
Новых DeepSeek-запросов нет. Тексты не переписываются, не транслитерируются и
не проходят отдельный LLM. Reference — прежний синтетический русский Qwen Aiden
из серии OmniVoice, с точной расшифровкой; записи людей не используются.

zero_shot, default10 Euler steps/top_k25, seed42,8threads. Native добавляет
стандартную boundary-строку CosyVoice к reference prompt; target digits не
разворачивает. Язык выводится моделью из текста, русского phoneme frontend нет.

## Диагностика и плеер

После завершения всех TTS (glob исключает служебные batch JSON по буквенной case):

```powershell
./.venv/Scripts/python.exe ml/tts/check_number_probes.py --output-dir audio-examples/cosyvoice3-local --sample-glob '*-s4[23]-[a-z]*.json'
./ml/tts/.venv/Scripts/python.exe ml/cosyvoice-tts/summarize.py
```

GigaAM CTC INT8 и Whisper small INT8 beam5, полные WAV, без текстовых подсказок.
ASR не заменяет оценку интонации/акцента/дробей пользователем. Native release не
экспортирует AR EOS/limit stop reason — подтверждается CLI/WAV, EOS не заявляется.
Offline путь; ни streaming TTFA, ни задержка физического проигрывания не измерены.
Таймер resident запроса исключает загрузку и CLI WAV save, включает reference/AR/
flow/HiFT. Batch wall с загрузкой отдельно сохранён. Фон/питание/температура не
контролировались, исторические скорости не являются строгим сравнением движков.

Новые WAV/TXT/метаданные/ASR/логи: `audio-examples/cosyvoice3-local`.
Плеер там же `index.html`, с сохранёнными Qwen/Omni на тех же фразах.
Отчёт: `docs/research/2026-11-03-cosyvoice3-local.md`/`.json`.

Источники:

- https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512
- https://github.com/FunAudioLLM/CosyVoice
- https://github.com/0xShug0/audio.cpp/blob/v0.9.3/docs/models/cosyvoice3.md
- https://huggingface.co/audio-cpp/audio.cpp-gguf

Общий актуальный плеер: `audio-examples/comparison/index.html`. Отдельные HTML-страницы удалены; старые отчёты сохранены как снимки предыдущих экспериментов. Заполнение единого набора и актуальная сводка: `ml/tts-gallery/README.md`.
