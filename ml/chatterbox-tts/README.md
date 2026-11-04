# Official Chatterbox Multilingual V3: CPU research

Следующий кандидат после CosyVoice3. Пользователь считает дроби/часть чисел
CosyVoice плохими, OmniVoice остаётся лидером качества, его задержка неприемлема.
Продолжаем пробы независимо от предложенного ассистентом порога скорости.
Без интеграции в приложение/диалог/вкладку «Синтез».

Официальный Python, `t3_model='v3'` (upstream default всё ещё V2), language_id='ru',
CPU FP32,8потоков/interop1. Отдельные модель и окружение, старые модели/пакеты
не меняются. Исходники Chatterbox/Perth и веса закреплены ревизиями/хешами,
пакеты в uv.lock. Установка официального watermark Perth сохранена, Dummy не
используется. Native audio.cpp v0.9.3 для этого опыта не используется: его
список допустимых Chatterbox языков явно исключает ru и tokenizer отвергает ru.

## Подготовка

```powershell
./ml/tts/.venv/Scripts/python.exe ml/chatterbox-tts/preservation.py
./ml/tts/.venv/Scripts/python.exe ml/chatterbox-tts/prepare.py
uv sync --project ml/chatterbox-tts --frozen --python 3.12 --link-mode copy
```

Для первого создания uv.lock убрать --frozen. При отсутствии uv в PATH Windows
использовать `$env:USERPROFILE/.local/bin/uv.exe`. Источники загружаются из pinned
GitHub ZIP, не из подвижного master. prepare.py может раздельно --only sources/
models; большие веса скачиваются4HTTP Range-потоками с полным pinned SHA/размером.
Малые файлы также проверены Git blob SHA1 и записаны с SHA256. Запросов к LLM API
нет; remote-api.txt не нужен. Модельные/source locks сохраняются в этой папке.

Модель `.models/chatterbox-multilingual-v3`; код `.runtime/chatterbox-source` и
`.runtime/chatterbox-perth-source`. Собственная .venv: PyTorch2.6.0+cpu/
torchaudio2.6.0+cpu, transformers5.2.0, numpy1.26.4, chatterbox-tts0.1.7,
resemble-perth1.1.0. Прежние окружения не обновляются.

## Последовательная генерация

```powershell
./ml/chatterbox-tts/run.ps1
```

Набор cases.json:6прежних исходных фраз (компас/RTX/числа/iPhone/DeepSeek Docker/
игры), повтор компаса, дополнительные RTX/числа seed43. Итого9попыток, seed42
для основного набора. `--case short` ограничивает проход; готовые WAV проверяются
и пропускаются по SHA, не затираются. No new text normalization/LLM preparation.

Прямой benchmark.py также доступен. run.ps1 перед запуском проверяет aux-lock и
задаёт PKUSEG_HOME только для процесса. В первом запуске штатный конструктор
скачал китайский segmenter в upstream user cache; он закреплён опубликованным
SHA и скопирован локально вместе с Cangjie cache в prepare_aux.py. Эти Chinese
helpers не участвуют в ru обработке. Их инициализация сохранена, не заменяется
заглушкой. В будущем startup может пройти полностью offline без повторной сети.

Сохраняется штатный punc_norm (пунктуация), lowercase/NFKD, [ru] language token.
Они записываются отдельно от исходного текста. Optional russian_text_stresser
не входит в upstream dependencies: наличие отмечается в environment; при
отсутствии используется штатный fallback без меток ударения. Внешнее развёртывание
чисел/транслитерация не добавляются. API defaults: exaggeration0.5/CFG0.5/T0.8/
repetition1.2/min_p0.05/top_p1.0/max1000speech tokens.

Reference — тот же прежний синтетический русский Qwen Aiden WAV, как у Omni/Cosy.
prepare_conditionals выполняется один раз и измеряется отдельно. Записи людей не
используются. Компас совпадает с reference transcript, остальные фразы отличаются.

Wrapper только измеряет T3/S3Gen/Perth и проверяет EOS6562 в исходном ответе T3;
параметры/алгоритмы генерации не заменяются. Публичный generate сохраняет штатный
40мс tail trim и watermark. Незавершённый по EOS результат WAV не принимается.
Синтез включает API preprocessing/T3/S3Gen/trim/watermark; imports/model load/
reference prep отдельно в lifecycle. Streaming TTFA/speaker latency не измеряются.
CPU desktop фон/питание/температура не контролировались; исторические скорости
не являются чистым сравнением движков.

## Проверка и прослушивание

Только после завершения TTS:

```powershell
./.venv/Scripts/python.exe ml/tts/check_number_probes.py --output-dir audio-examples/chatterbox-multilingual-v3 --sample-glob 'python-v3-s4[23]-*.json'
./ml/chatterbox-tts/.venv/Scripts/python.exe ml/chatterbox-tts/summarize.py
```

Полные WAV двумя ASR без подсказок, прежние GigaAM INT8/Whisper small INT8 beam5.
ASR не оценивает естественность/акцент/правильную грамматику дроби.
Новые файлы: `audio-examples/chatterbox-multilingual-v3`, плеер index.html.
Отчёт: `docs/research/2026-11-03-chatterbox-multilingual-v3.md`/`.json`.

Источники:

- https://github.com/resemble-ai/chatterbox
- https://huggingface.co/ResembleAI/chatterbox
- https://github.com/resemble-ai/Perth

Общий актуальный плеер: `audio-examples/comparison/index.html`. Отдельные HTML-страницы удалены; старые отчёты сохранены как снимки предыдущих экспериментов. Заполнение единого набора и актуальная сводка: `ml/tts-gallery/README.md`.
