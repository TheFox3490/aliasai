# Отдельный эксперимент Silero TTS

Официальный `v5_6_ru`, CPU PyTorch, пять голосов. Это исследовательский стенд;
приложение и озвучка диалога не менялись.

```powershell
uv sync --project ml/silero-tts --frozen --python 3.12 --link-mode copy
.\ml\silero-tts\.venv\Scripts\python.exe ml/silero-tts/prepare.py
pwsh -NoProfile -File ml/silero-tts/run.ps1 -Mode All
.\ml\silero-tts\.venv\Scripts\python.exe ml/silero-tts/trace_text.py
.\.venv\Scripts\python.exe ml/silero-tts/check_audio.py
.\ml\silero-tts\.venv\Scripts\python.exe ml/silero-tts/summarize.py
```

Предполагается наличие предыдущего Qwen-эксперимента и подготовленной GigaAM.
Окружение Silero изолировано. `model-lock.json` закрепляет SHA официального
пакета и снимков README/каталога/LICENSE. При проблеме Python TLS подготовка
использует системный curl с включённой проверкой сертификатов.

`run.ps1 -Mode Benchmark`: исходные неизменённые тексты на 24/48кГц и 4/8потоках.
`-Mode Voices`: четыре дополнительных голоса на исходных текстах.
`-Mode Extra`: русские реплики пяти голосов и отдельно кириллические названия.
Повтор генерации сверяет готовые WAV/SHA и не перезаписывает их. Диагностические
трассы/ASR требуют отдельного первого запуска, существующие результаты не затирают.

Латинские названия русский пакет **удаляет**. Сырой тест не подменён:
`pronunciation-cases.json` отдельно показывает ручные кириллические подсказки.
Трасса `prepare_text_input` побитово воспроизвела WAV без инструментирования.

Плеер: `audio-examples/comparison/index.html`.
Отчёт: `docs/research/2026-11-03-silero-tts-cpu.md/.json`.
Автоматическое ASR не оценивает естественность, ударения или тембр.

У снимка LICENSE заголовок `Attribution-NonCommercial-ShareAlike 4.0 International`;
README обозначает CC BY-NC. Оба исходных файла сохранены с SHA.

Общий актуальный плеер: `audio-examples/comparison/index.html`. Отдельные HTML-страницы удалены; старые отчёты сохранены как снимки предыдущих экспериментов. Заполнение единого набора и актуальная сводка: `ml/tts-gallery/README.md`.
