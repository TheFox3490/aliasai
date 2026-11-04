# VoxCPM2: отдельный исследовательский стенд

Не интегрирован в AliasAI. Веса и исходники официальные, закреплены в lock JSON.
Native audio.cpp v0.9.3 Vulkan из существующего стенда OmniVoice; LM F16,
AudioVAE в исходной точности. `audiovae.pth` переупакован в safetensors без
изменения тензоров, все значения/имена/формы/dtype сверяются. GGUF/Q8 не используется.

```powershell
uv sync --project ml/voxcpm2-tts --python 3.12 --locked
ml/voxcpm2-tts/.venv/Scripts/python.exe ml/voxcpm2-tts/preservation.py
ml/voxcpm2-tts/.venv/Scripts/python.exe ml/voxcpm2-tts/prepare.py
./ml/voxcpm2-tts/run.ps1 -Mode all
```

Режимы: `native`, `official`, `stream`, `asr`, `summary`. Запускать строго
последовательно; не запускать ASR и другие модели одновременно с замером TTS.
Успешные примеры проверяются по SHA и пропускаются. Неиндексированные WAV
автоматически не затираются: нужно восстановить метаданные из сохранённых логов.
Ошибки/тайм-ауты и выполненные части native batch сохраняются. Upstream native
runtime устанавливается отдельно по `ml/omnivoice-tts/native-lock.json`.

Официальный CPU-контроль импортирует закреплённые исходники из `.runtime/voxcpm-source/src`,
без правок. Окружение содержит зависимости именно inference-пути: веб-интерфейс,
обучение, denoiser и нормализатор не устанавливаются/не используются. Исходники
также поддерживают полноценный upstream install; он здесь не тестировался.
Upstream сохраняет BF16 на CPU. Для явного FP32-контроля создаётся отдельный
`.models/voxcpm2-cpu-fp32`: dtype=float32 в отдельном config.json, остальные файлы —
проверенные побитово одинаковые hardlinks, используемые только для чтения.
Исходные файлы не редактируются; cpu-view-lock.json закрепляет view/override.
AudioVAE FP32; optimize/compile выключены. Первый запуск остановился до генерации
из-за ошибочного ожидания автоматического CPU→FP32; лог сохранён, не считать это
ошибкой модели или неудачным аудиопримером.
Наблюдающий stop-head hook проверяет настоящий stop classifier, не изменяя logits.
Native v0.9.3 не сообщает finish reason: EOS ему не приписываем.

Семь native seed42 (шесть текстов и повтор), RTX/числа seed43; три официальных CPU
seed42. CFG2, десять шагов, max4096 с дополнительным upstream ratio bound,
offline retry до трёх попыток. Исходные числа и латиница, без LLM-подготовки,
normalize/denoise выключены. Синтетический Qwen Aiden — тот же reference, что у
Omni/Cosy/Chatterbox; это не запись человека. VoxCPM2 получает isolated reference
без transcript/continuation prompt. Компас совпадает с текстом reference, это контроль.

Streaming — RTX seed42, retry=False, grow1→2→4, context3. Измеряется первая полная
порция WAV от запуска процесса с загрузкой/подготовкой/записью файла, опрос20мс.
Это не тёплый TTFA или задержка до звука в динамиках. API генерирует48kHz mono,
WAV PCM16. ASR после синтеза: полные WAV, GigaAM CTC INT8 и Whisper small INT8,
без подсказок. Акцент, естественность, склонения и интонацию оценивает слушатель.

Плеер: `audio-examples/comparison/index.html`, отчёт:
`docs/research/2026-11-03-voxcpm2-local.md/.json`. Старые веса/аудио/runtime
защищены preservation.json; отчёты и HTML могут дополняться ссылками и обратной связью.

Источники: https://github.com/OpenBMB/VoxCPM,
https://huggingface.co/openbmb/VoxCPM2,
https://github.com/0xShug0/audio.cpp/tree/v0.9.3.

Общий актуальный плеер: `audio-examples/comparison/index.html`. Отдельные HTML-страницы удалены; старые отчёты сохранены как снимки предыдущих экспериментов. Заполнение единого набора и актуальная сводка: `ml/tts-gallery/README.md`.
