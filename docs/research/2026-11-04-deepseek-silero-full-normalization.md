# DeepSeek и Silero на тех же шести фразах

DeepSeek V4.1 Flash 1017 сохранил оба номера RTX, правильно записал GitHub кириллицей и сохранил абзац с дробью. Silero озвучила точные ответы. Whisper восстановил RTX 3070, RTX 4070 и 8 гигабайт, а GigaAM распознала оба номера и объём памяти словами.

«Гитхаб» и «тайпскрипте» есть в тексте DeepSeek, но оба распознавателя записали их с фонетическими искажениями. Произношение можно проверить по WAV. В Docker-реплике только Whisper добавил фразу «Подписывайтесь на наш канал», которой нет во входе Silero и расшифровке GigaAM. Эту вставку нельзя уверенно приписать синтезу.

Промпт и входы совпадают с [экспериментом Gemma](2026-11-04-gemma-silero-full-normalization.md). Шесть независимых запросов через существующий RouterAI, provider BytePlus, температура 1, reasoning high, без истории. Два распознавателя локальны. Silero Eugene, CPU 4 потока, 48 кГц. У компаса и числового абзаца WAV побитово совпали с опытом Gemma.

HTTPS-запросы заняли 1.83–8.30 с, медиана 3.25 с. В пяти запросах провайдер сообщил по 512 кэшированных входных токенов. Прогретая Silero заняла 0.14–0.45 с. Это задержка облачного запроса на данной выборке. Медиана локальной Gemma при температуре 1 в предыдущем опыте была 8,87 с.

Повтор платных запросов: `node ml/probe_deepseek_normalization.cjs --remote`. Для повторной озвучки поле `cases` в [JSON](2026-11-04-deepseek-silero-full-normalization.json) подходит для `ml/silero-tts/benchmark.py --group deepseek-full --speaker eugene --sample-rate 48000 --threads 4 --cases-file docs/research/2026-11-04-deepseek-silero-full-normalization.json`.

## short

Исходная фраза — «Это компас? Он помогает определить стороны света.»

> Это компас? Он помогает определить стороны света.

[DeepSeek → Silero](../../audio-examples/silero-tts-v5_6-ru/deepseek-full-eugene-48k-t4-short.wav) · [Gemma T1 → Silero](../../audio-examples/silero-tts-v5_6-ru/gemma-full-eugene-48k-t4-short.wav) · [Исходный текст → Silero](../../audio-examples/silero-tts-v5_6-ru/bench-eugene-48k-t4-short.wav)

- GigaAM — это компас он помогает определить стороны света
- Whisper — Это компас, он помогает определить стороны света.

## docker

Исходная фраза — «О, это классика! Упаковка приложения со всеми зависимостями в единый образ — это же Docker (контейнеризация).»

> О, это классика! Упаковка приложения со всеми зависимостями в единый образ — это же Докер (контейнеризация).

[DeepSeek → Silero](../../audio-examples/silero-tts-v5_6-ru/deepseek-full-eugene-48k-t4-docker.wav) · [Gemma T1 → Silero](../../audio-examples/silero-tts-v5_6-ru/gemma-full-eugene-48k-t4-docker.wav) · [Исходный текст → Silero](../../audio-examples/silero-tts-v5_6-ru/bench-eugene-48k-t4-docker.wav)

- GigaAM — о это классика упаковка приложения со всеми зависимостями в единый образ это же докер контейнеризация
- Whisper — О, это классика! Упаковка приложения со всеми зависимостями в единый образ. Это же докер континеризация. Подписывайтесь на наш канал и подписывайтесь на наш канал.

## gaming

Исходная фраза — «Ага, теперь пазл сложился: Half-Life — это же Valve! А портативная консоль, которая сейчас очень популярна, — это Steam Deck, ну и VR-шлем Index у них тоже есть. Так что мой ответ — Valve.»

> Ага, теперь пазл сложился: Халф-Лайф — это же Валв! А портативная консоль, которая сейчас очень популярна, — это Стим Дек, ну и ви-ар шлем Индекс у них тоже есть. Так что мой ответ — Валв.

[DeepSeek → Silero](../../audio-examples/silero-tts-v5_6-ru/deepseek-full-eugene-48k-t4-gaming.wav) · [Gemma T1 → Silero](../../audio-examples/silero-tts-v5_6-ru/gemma-full-eugene-48k-t4-gaming.wav) · [Исходный текст → Silero](../../audio-examples/silero-tts-v5_6-ru/bench-eugene-48k-t4-gaming.wav)

- GigaAM — ага теперь пазл сложился халф лайф это же валф а портативная консоль которая сейчас очень популярна это стим дек но и виершлем индекс у них тоже есть так что мой ответ валф
- Whisper — Ага, теперь пазл сложился. Half-Life — это же Valve. А портативная консоли, которая сейчас очень популярна, это Steam Deck, но и VRShlome индекс у них тоже есть. Так что мой ответ — Valve.

## iphone

Исходная фраза — «На iPhone можно открыть GitHub и посмотреть проект на TypeScript.»

> На айфоне можно открыть гитхаб и посмотреть проект на тайпскрипте.

[DeepSeek → Silero](../../audio-examples/silero-tts-v5_6-ru/deepseek-full-eugene-48k-t4-iphone.wav) · [Gemma T1 → Silero](../../audio-examples/silero-tts-v5_6-ru/gemma-full-eugene-48k-t4-iphone.wav) · [Исходный текст → Silero](../../audio-examples/silero-tts-v5_6-ru/bench-eugene-48k-t4-iphone.wav)

- GigaAM — на айфоне можно открыть гидхэб и посмотреть проект на тепскрипте
- Whisper — На айфоне можно открыть гитхэп и посмотреть проект на тэпскрипти.

## hardware

Исходная фраза — «Это RTX 3070, а не RTX 4070. На ней 8 ГБ памяти.»

> Это эр-ти-экс три тысячи семьдесят, а не эр-ти-экс четыре тысячи семьдесят. На ней восемь гигабайт памяти.

[DeepSeek → Silero](../../audio-examples/silero-tts-v5_6-ru/deepseek-full-eugene-48k-t4-hardware.wav) · [Gemma T1 → Silero](../../audio-examples/silero-tts-v5_6-ru/gemma-full-eugene-48k-t4-hardware.wav) · [Исходный текст → Silero](../../audio-examples/silero-tts-v5_6-ru/bench-eugene-48k-t4-hardware.wav)

- GigaAM — это эртиикс три тысячи семьдесят а не эртиикс четыре тысячи семьдесят на ней восемь гигабайт памяти
- Whisper — Это RTX 3070, а не RTX 4070, на ней 8 гигабайт памяти.

## numbers

Исходная фраза — «В 2026 году мы записали 12 реплик. Точность выросла на 25 процентов, а среднее время ответа составило 3,14 секунды.»

> В две тысячи двадцать шестом году мы записали двенадцать реплик. Точность выросла на двадцать пять процентов, а среднее время ответа составило три целых четырнадцать сотых секунды.

[DeepSeek → Silero](../../audio-examples/silero-tts-v5_6-ru/deepseek-full-eugene-48k-t4-numbers.wav) · [Gemma T1 → Silero](../../audio-examples/silero-tts-v5_6-ru/gemma-full-eugene-48k-t4-numbers.wav) · [Исходный текст → Silero](../../audio-examples/silero-tts-v5_6-ru/bench-eugene-48k-t4-numbers.wav)

- GigaAM — в две тысячи двадцать шестом году мы записали двенадцать реплик точность выросла на двадцать пять процентов а среднее время ответа составило три целых четырнадцать сотых секунды
- Whisper — В 2026 году мы записали 12 реплиг, точность выросла на 25%, а среднее время ответа составила 3,14 секунды.
