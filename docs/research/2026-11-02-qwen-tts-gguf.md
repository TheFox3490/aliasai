# Qwen3-TTS 0.6B CustomVoice: конвертация для llama.cpp

На нашем i7-1355U / 32 ГиБ RAM конвертация **получилась без дискретной GPU**.
Созданы talker Q8_0 и predictor/decoder F16/F32, всего 1 249 314 272 байта.
Однако полноценный синтез CustomVoice через штатный llama-tts b12032 пока
**не работает**: обнаружены ограничения конвертера и native pipeline.
Ускорение относительно PyTorch этим опытом не подтверждено, аудио не создано.

Исходные веса, готовые шесть WAV, окружение PyTorch и приложение не менялись.
Пользователь оценил русский звук прежних примеров положительно. Проверку
английских названий внутри русской речи этот опыт не выполняет.

## Артефакты и ресурсы

Исходник: Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice,
revision `85e237c12c027371202489a0ec509ded67b5e4b5`, проверен по ml/tts/model-lock.json.
Конвертер совпадает с имеющимся runtime: llama.cpp b12032,
commit `dde879bc4f954b809892fd0d660515f42536394a`.

| Файл в .models/qwen3-tts-0.6b-customvoice-llamacpp | Размер, байт | Тензоры | Конвертация |
|---|---:|---|---:|
| talker-Q8_0.gguf | 646 210 912 | 198 Q8_0 + 113 F32 | 53,74 с |
| mmproj-customvoice-F16.gguf | 603 103 360 | 130 F16 + 170 F32 | 5,69 с |

Второй файл намеренно не целиком Q8_0: используется штатная политика
конвертера, сохраняющая чувствительные части F32, остальные F16. В частности,
down projection кодового предсказателя нельзя бездумно привести к F16:
upstream отмечает значения вне его диапазона.

Talker измерен PowerShell Stopwatch вокруг успешного процесса конвертера;
первая неудачная попытка без sentencepiece в 53,74 с не включена. Один снимок
Get-Process во время конвертации показал working set 4025 МиБ и уже достигнутый
peak 4618 МиБ. Это наблюдение, не полный замер пика за весь процесс.
Mmproj: PeakWorkingSetSize 889 176 064 байта; время включает импорты/экспорт,
исключает предварительную SHA-проверку исходников и итоговое хеширование GGUF.

Конвертация использует существующий Python 3.12.12 / torch 2.10.0+cpu /
Transformers 4.57.3 / numpy 2.5.4. Недостающий sentencepiece 0.2.1 установлен
в отдельный .runtime/llama-conversion-deps, зависимости ml/tts/.venv не менялись.
Это эмпирически проверенный набор для этой модели, а не полное соответствие
общему requirements всего upstream-конвертера.

Оба GGUF прочитаны через GGUFReader; SHA и состав типов сохранены в соседнем
JSON. Все F16/F32 тензоры проверены на отсутствие NaN/Inf. Найдены все девять
специальных токенов готовых голосов, например `<|spk_aiden|>` с ID 154797.
Наличие токенов не доказывает правильность звучания после квантования.

## Что сломано в штатной поддержке CustomVoice

1. Прямой `convert_hf_to_gguf.py --mmproj` завершился ошибкой
   `ValueError: vision_config / audio_config not found in hparams`.
   Защита от отсутствующего speaker_encoder_config уже есть в b12032, но
   следующий слой MmprojModel всё ещё требует конфигурацию компонента.
   CustomVoice использует готовые speaker embeddings, отдельного кодировщика
   референсного голоса в этих весах нет.
2. ml/tts/convert_llamacpp.py обходит именно экспорт: использует реальную
   конфигурацию code predictor для инициализации MmprojModel, сохраняет
   predictor/decoder и ставит `clip.has_audio_encoder=false`.
   Вымышленные веса кодировщика не добавляются; upstream source не патчится.
3. CPU llama-tts прочитал talker, создал контекст и загрузил все 300 тензоров
   predictor/decoder. Затем mtmd.cpp отклонил mmproj с сообщением
   `Failed to load CLIP model`. Причина в исходнике: исключение для модели
   без входного encoder сейчас сделано только для PROJECTOR_TYPE_SOPRANO.
   Наш Qwen имеет PROJECTOR_TYPE_QWEN3TTS_GEN, поэтому условие его отклоняет.
4. Даже обхода этого условия недостаточно: Qwen-реализация set_input в
   mtmd-helper-gen.cpp не использует inp->voice. Параметр `--tts-voice aiden`
   CLI принимает, но speaker embedding CustomVoice из него не выбирается.
   Без исправления это не будет сопоставимый с generate_custom_voice тест.

Документация штатного TTS демонстрирует **Base**, а не готовые голоса CustomVoice.
Этот результат уточняет прежнее предположение, что достаточно одного GGUF.

## Проверка native запуска

Использован уже установленный CPU runtime, без изменений его DLL/EXE.
Короткий лимит 16 кадров — только страховка диагностического запуска,
не настройка для озвучивания или сравнения качества. Выход exit=1, около
1,41 с до отказа загрузки; генерация не началась, WAV не создан.
Повтор с --verbose подтвердил загрузку всех тензоров.
Vulkan не измерялся: сначала нужно исправить общий путь CustomVoice.

```powershell
.\.runtime\llama-b12032\llama-tts.exe -m .models/qwen3-tts-0.6b-customvoice-llamacpp/talker-Q8_0.gguf --mmproj .models/qwen3-tts-0.6b-customvoice-llamacpp/mmproj-customvoice-F16.gguf -p 'Это компас.' --tts-lang ru --tts-voice aiden -c 512 -n 16 -t 8 -tb 8 -ngl 0 --no-mmproj-offload --temp 0.9 --top-k 50 --top-p 1 --repeat-penalty 1.05 --seed 42 --output .models/qwen3-tts-0.6b-customvoice-llamacpp/diagnostic-truncated.wav
```

Логи остаются рядом с GGUF в игнорируемой папке. Метаданные, SHA артефактов,
результат проверки и параметры опыта — 2026-11-02-qwen-tts-gguf.json.

## Повторение конвертации

Запускать из корня репозитория после подготовки исходной модели по ml/tts/README.md.
Папка исходников должна иметь точный commit и не содержать правок.
Скрипт проверяет SHA всех исходных файлов и отказывается перезаписывать
существующие GGUF, логи или результат своего опыта.

```powershell
git clone --depth 1 --branch b12032 https://github.com/ggml-org/llama.cpp.git .runtime/llama-source-b12032
uv pip install --python ml/tts/.venv/Scripts/python.exe --target .runtime/llama-conversion-deps sentencepiece==0.2.1
.\ml\tts\.venv\Scripts\python.exe ml/tts/convert_llamacpp.py --part talker
.\ml\tts\.venv\Scripts\python.exe ml/tts/convert_llamacpp.py --part mmproj
```

В текущем опыте talker создан прямым upstream-конвертером, до появления wrapper;
исправление wrapper касается только mmproj. JSON фиксирует это различие.

## Следующий технический шаг

Для продолжения именно на llama.cpp нужна отдельная экспериментальная сборка:
разрешить Qwen decoder-only mmproj и подключить встроенный speaker token
к правильной позиции входных embeddings. Затем проверить соответствие
официальной подготовке prompt и EOS, послушать русский/английские имена и
измерить CPU/Vulkan. Компилятор/CMake на PATH в этой сессии не обнаружены;
native-сборка и её установка сейчас не выполнялись. Рабочий Gemma runtime
для этого заменять не следует.

Это доработка поддержки модели в имеющемся движке; подключение ещё одного
движка не обязательно. До успешного сквозного синтеза обещать ускорение нельзя.

## Первичные источники

- [Модель Qwen CustomVoice](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice).
- [TTS README b12032](https://github.com/ggml-org/llama.cpp/blob/b12032/tools/tts/README.md).
- [Конвертер b12032](https://github.com/ggml-org/llama.cpp/blob/b12032/conversion/qwen3tts.py).
- [Проверка gen-only b12032](https://github.com/ggml-org/llama.cpp/blob/b12032/tools/mtmd/mtmd.cpp#L663).
- [Подготовка входа Qwen b12032](https://github.com/ggml-org/llama.cpp/blob/b12032/tools/mtmd/mtmd-helper-gen.cpp#L156).
- [Ранее закрытая ошибка отсутствующего speaker_encoder_config](https://github.com/ggml-org/llama.cpp/issues/29088).
