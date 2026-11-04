# Полная нормализация для Qwen 0.6B

[Плеер сравнения](../../audio-examples/offline-normalization/index.html) · [Все входы, записи и расшифровки](2026-11-04-qwen-full-normalization.json)

К восьми фразам из [прошлого опыта](2026-11-04-offline-tts-listening.md) добавлен третий вариант Qwen. Он получает тот же текст после полной подготовки, что и Silero. Для Docker добавлен отдельный контроль с заменой только «дакэр» на «Докер». Движок Qwen3-TTS 0.6B CustomVoice, Aiden, Vulkan, seed 42 и параметры генерации совпадают с предыдущими вариантами. Из восьми полных входов четыре совпали с уже озвученными побуквенно. Их WAV переиспользованы и помечены. Синтезировано пять новых записей, включая контроль Docker.

| Фраза | Что изменилось в расшифровках |
| --- | --- |
| Docker | На оригинальном `Docker` Whisper дал «доктор контейнеризации». На автоматическом «дакэр» оба ASR исказили название. На ручном «Докер» GigaAM распознала всю реплику с названием. Whisper зациклился на первом «О» при обработке целого файла. Отдельный прогон последних пяти секунд той же записи вернул «Зависимостями в единый образ это же докер контейнеризация». |
| GitHub / TypeScript | После полной подготовки Whisper распознал iPhone, GitHub и TypeScript. В прежнем варианте GitHub был «гид-хобби». |
| RTX 3070/4070 | Оба номера восстановились с латинским `RTX` и с «эр-ти-экс». |
| USB-C / Bluetooth | Whisper восстановил оба названия при сохранении латиницы. С автоматической кириллицей USB-C стал «ю-ю-с-б-си». |

Диагностика последних пяти секунд Docker выполнена без изменения WAV. Она относится к фрагменту с названием. Полная расшифровка Whisper сохранена в плеере и JSON. Расшифровки помогают найти места для прослушивания. Тембр и естественность по ним не оценивались.

В плеере 41 позиция и 32 уникальных WAV. SHA и настройки проверены. Два ASR обработали пять новых WAV, прежние расшифровки связаны по SHA. В Electron проверены все 41 позиция, перемотка, навигация, компактный вид и остановка предыдущего звука при запуске другого.

Для воспроизведения расширения после предыдущей серии:

```powershell
ml/tts-normalization/.venv/Scripts/python.exe ml/tts-normalization/listening.py --qwen-full
ml/tts-normalization/.venv/Scripts/python.exe ml/tts-normalization/publish_listening.py --qwen-full --prepare-asr
.venv/Scripts/python.exe ml/tts/check_number_probes.py --output-dir audio-examples/offline-normalization --sample-glob 'sample-ab-*.json'
ml/tts-normalization/.venv/Scripts/python.exe ml/tts-normalization/publish_listening.py --qwen-full
```
