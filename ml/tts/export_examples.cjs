const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {inspectWav}=require('../../dist-electron/shared/wav.js');
const root=path.resolve(__dirname,'../..'),directory=path.join(root,'audio-examples/qwen3-tts-0.6b-customvoice');
const data=JSON.parse(fs.readFileSync(path.join(directory,'results.json'),'utf8'));assert.equal(data.results.length,6);
const sha=b=>createHash('sha256').update(b).digest('hex');
const results=data.results.map(r=>{const wav=fs.readFileSync(path.join(directory,r.audioPath)),info=inspectWav(wav,80);assert.equal(sha(wav),r.sha256);assert.equal(info.durationSeconds,r.durationSeconds);assert.equal(r.environment.finishReason,'eos');
 let sum=0,peak=0,clipped=0;for(let i=44;i<wav.length;i+=2){const v=wav.readInt16LE(i);sum+=(v/32768)**2;peak=Math.max(peak,Math.abs(v)/32768);if(v===32767||v===-32768)clipped++;}
 assert(peak>0);return{...r,signal:{rms:Math.sqrt(sum/info.samples),peak,clippedSamples:clipped,totalSamples:info.samples}};});
const warm=results.filter(r=>!r.coldModel),median=values=>{const s=values.toSorted((a,b)=>a-b);return s[Math.floor(s.length/2)];};
const report={date:'2026-11-02',model:data.model,modelRevision:results[0].environment.revision,device:data.device,dtype:data.dtype,
 source:data.source,sourceSha256:data.sourceSha256,items:data.items,results,
 summary:{files:results.length,totalAudioSeconds:results.reduce((s,r)=>s+r.durationSeconds,0),warmRtfMedian:median(warm.map(r=>r.timing.realTimeFactor)),
  warmRtfMin:Math.min(...warm.map(r=>r.timing.realTimeFactor)),warmRtfMax:Math.max(...warm.map(r=>r.timing.realTimeFactor)),
  peakWorkingSetMiB:Math.max(...results.map(r=>r.environment.memoryMiB.peakWorkingSet))},
 limitations:['No streaming: first playable audio is the complete WAV, not first codec token.','One pass per text/voice, same seed42; not a controlled throughput benchmark. Some lightweight type/unit checks overlapped the run; OS background load not isolated.',
  'WAV/SHA/finite signal/codec EOS checked. No independent listening or transcription-based quality scoring. User will judge pronunciation, accent and naturalness.',
  'Preset voices are native English or Chinese, language=Russian; not voice cloning. App integration and Synthesis tab remain pending.']};
const output=path.join(root,'docs/research/2026-11-02-qwen-tts-cpu');
fs.writeFileSync(output+'.json',JSON.stringify(report,null,2)+'\n');
const lines=['# Qwen3-TTS 0.6B: локальные CPU-примеры','','2 ноября 2026, Europe/Saratov. Подготовка и замеры по поручению пользователя; приложение не интегрировано.','',
 'Модель: Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice, revision '+report.modelRevision+'. CPU Intel Core i7-1355U, Windows11, RAM32ГБ. PyTorch FP32/SDPA,8потоков,interop1,seed42. Модель/аудиодекодер остаются в одном worker между запросами.','',
 '| Пример | Голос | Аудио, с | Генерация, с | RTF |','| --- | --- | ---: | ---: | ---: |'];
for(const r of results)lines.push(`| ${r.id} | ${r.voice} | ${r.durationSeconds.toFixed(2)} | ${(r.timing.synthesisMs/1000).toFixed(2)} | ${r.timing.realTimeFactor.toFixed(2)} |`);
const first=results[0];lines.push('',`У первого вызова подготовка процесса/проверка весов/импорты ${(first.timing.readyMs/1000).toFixed(2)}с, загрузка модели ${(first.timing.modelLoadMs/1000).toFixed(2)}с, полный вызов ${(first.timing.totalMs/1000).toFixed(2)}с. У последующих modelLoadMs=0.`,
 '',`Прогретый RTF ${report.summary.warmRtfMin.toFixed(2)}–${report.summary.warmRtfMax.toFixed(2)}, медиана ${report.summary.warmRtfMedian.toFixed(2)}. RTF>1 означает медленнее воспроизведения. Пиковый working set worker ${(report.summary.peakWorkingSetMiB/1024).toFixed(2)}ГиБ.`,
 '', 'В текущем FP32 CPU-режиме задержка велика для живого диалога. Это исходная проба качества, не окончательный вывод о скорости всех runtime/квантов этой модели. Генерация возвращает полный WAV; streaming TTFA не измерен. В будущей интеграции держать модель загруженной полезно, но прогрев сам по себе разницу не устранил.',
 '', '## Прослушивание','', 'Папка: audio-examples/qwen3-tts-0.6b-customvoice/. Открыть index.html для локальных плееров или WAV напрямую. Рядом TXT и results.json с исходным DeepSeek content, точным текстом синтеза, sourceResponseId, SHA и настройками. Первые три примера отличаются только голосом.',
 '', 'Тексты — прежние финальные ответы DeepSeek; запросов RouterAI не делалось, reasoning не использовался. Готовые Aiden/Ryan — английские голоса, Serena — китайский, синтез задан Russian. Качество русского/акцент/ударения предстоит оценить пользователю.',
 '', 'Проверены все WAV: PCM16 mono24кГц, SHA, ненулевой конечный сигнал и codec EOS. Это проверка целостности, не человеческая оценка звучания. Аудиопримеры/веса игнорируются Git; опубликованный JSON сохраняет точный текст/метрики/происхождение для воспроизводимости.',
 '', '## Ограничения замеров','', 'Один проход на каждую пару текст/голос, seed42, разные длины выходов. Фоновая нагрузка ОС не изолирована; часть прогона пересеклась с небольшими проверками типов/тестами. Эти числа показывают наблюдавшуюся задержку и порядок величины, не строгий сравнительный benchmark.',
 '', '## Подготовлено для интеграции','', 'shared/tts.ts — типы запроса/результата/фаз, electron/tts.cts — отменяемый PythonTtsEngine, ml/tts/worker.py — offline JSONL, CLI и генератор примеров в ml/tts. main/dialogue не импортируют новый адаптер, NullTts/UI/рабочие БД прежние. Подробности в ml/tts/README.md; требования будущей вкладки — docs/synthesis-design.md.',
 '', 'Сборка/typecheck и61unit/integration tests прошли. Новые проверки покрывают resident reuse, WAV/path/SHA, request errors, отмену/timeout/busy/dispose и длинные TTS-WAV: для синтеза до80с, лимит входной записи по умолчанию по-прежнему20с.',
 '', 'Источники: [официальный Qwen](https://github.com/QwenLM/Qwen3-TTS), [checkpoint](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice). В установленном qwen-tts0.1.1 для0b6 instruct игнорируется; не считать управление эмоциями текстовой инструкцией доступным в этой пробе.','');
fs.writeFileSync(output+'.md',lines.join('\n'));console.log(JSON.stringify(report.summary));
