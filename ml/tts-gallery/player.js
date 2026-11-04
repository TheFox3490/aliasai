(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('catalog-data').textContent);
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = value => Number.isFinite(value) ? value.toLocaleString('ru-RU',{minimumFractionDigits:1,maximumFractionDigits:2}) : '—';
  const models = new Map(data.models.map(m => [m.id,m]));
  const records = new Map(data.records.map(r => [r.id,r]));
  const phrases = new Map(data.phrases.map(p => [p.id,p]));
  const state = {mode:'compare',phrase:'hardware',libraryPhrase:'all',models:new Set(models.keys()),search:'',
    comparisonScope:'sample',libraryScope:'all',preparation:'all',variants:new Map(),page:0,sort:'model',slots:{a:null,b:null},
    stats:{dataset:'all6',backend:'all',sort:'newest',excludeLoss:false,profiles:{}}};
  let queue = [], queueActive = false, queuedAudio = null;
  const kindLabels = {sample:'Основная запись',history:'История настройки',technical:'Техническая проба',chunk:'Часть потока',copy:'Рабочая копия'};
  const status = value => { $('status').textContent = value; };
  const playIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z" fill="currentColor"/></svg>';
  const pauseIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h3v12H6zm5 0h3v12h-3z" fill="currentColor"/></svg>';
  const clock = (time,round=false) => {const n=Number.isFinite(time)?(round?Math.ceil(time):Math.floor(time)):0;return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');};
  function player(r) {
    return `<div class="voice-player"><button class="player-toggle" aria-label="Воспроизвести ${esc(r.name)}">${playIcon}</button><div class="player-track"><input class="player-seek" aria-label="Перемотка ${esc(r.name)}" type="range" min="0" max="${r.duration}" step="0.01" value="0"><span class="player-time">0:00 / ${clock(r.duration,true)}</span></div><audio preload="metadata" data-record="${esc(r.id)}" src="${esc(r.url)}"></audio></div>`;
  }
  function updatePlayer(audio) {
    const container=audio.closest('.voice-player');if(!container)return;
    const toggle=container.querySelector('.player-toggle'),seek=container.querySelector('.player-seek');
    if(toggle.dataset.playing!==String(!audio.paused)){
      toggle.innerHTML=audio.paused?playIcon:pauseIcon;
      toggle.dataset.playing=String(!audio.paused);
      toggle.setAttribute('aria-label',(audio.paused?'Воспроизвести ':'Приостановить ')+(records.get(audio.dataset.record)?.name||''));
    }
    const duration=Number.isFinite(audio.duration)?audio.duration:records.get(audio.dataset.record)?.duration||0;
    seek.max=duration;seek.value=Math.min(audio.currentTime,duration);
    container.querySelector('.player-time').textContent=clock(audio.currentTime)+' / '+clock(duration,true);
  }
  function stopAll(message) {
    queue=[]; queueActive=false; queuedAudio=null;
    document.querySelectorAll('audio').forEach(a=>a.pause());
    if (message) status(message);
  }
  function available() {
    const scope = state.mode==='compare' ? state.comparisonScope : state.libraryScope;
    return data.records.filter(r => state.models.has(r.model) && (scope==='all'||r.kind===scope) &&
      (state.preparation==='all'||(state.preparation==='prepared')===r.transformed) &&
      (!state.search || [r.text,r.inputText,r.preparedText,r.profile,r.name,r.sourceFolder,models.get(r.model).name,...r.asr.map(a=>a.text)]
        .join(' ').toLocaleLowerCase('ru').includes(state.search)));
  }
  function preference(r) {
    let score=(r.kind==='sample'?100:0)+(r.transformed?0:30)+(r.repeat?0:10)+(Number(r.seed)===42?5:0);
    if (/vulkan/i.test(r.backend)) score+=5;
    if (r.model==='omni') score+=Number(r.steps||0);
    if (r.model==='qwen06'&&r.sourceFolder==='qwen3-tts-benchmark-20261102') score+=8;
    if (r.name.includes('vulkan-all')) score+=12;
    if (/aiden|eugene|qwen-reference/i.test(r.voice||'')) score+=4;
    if (r.sampleRate===24000) score+=2;
    return score;
  }
  const order = (a,b) => preference(b)-preference(a)||a.profile.localeCompare(b.profile,'ru')||a.id.localeCompare(b.id);
  function phraseList(rows) {
    const counts = new Map();
    rows.forEach(r=>{if(!counts.has(r.phrase))counts.set(r.phrase,[]);counts.get(r.phrase).push(r);});
    $('phrase-count').textContent=counts.size;
    const selected = state.mode==='compare'?state.phrase:state.libraryPhrase;
    let out = state.mode==='library' ? `<button class="phrase ${selected==='all'?'selected':''}" data-phrase="all"><b>Все фразы</b><small>${rows.length} файлов</small></button>` : '';
    for (const phrase of data.phrases) {
      const group=counts.get(phrase.id); if(!group)continue;
      out+=`<button class="phrase ${selected===phrase.id?'selected':''}" data-phrase="${esc(phrase.id)}" aria-pressed="${selected===phrase.id}"><b>${esc(phrase.title)}</b><small>${new Set(group.map(r=>r.model)).size} моделей · ${group.length} файлов</small></button>`;
    }
    $('phrases').innerHTML=out||'<p class="empty">Нет подходящих фраз</p>';
  }
  function details(r) {
    let result='';
    if (r.inputText && r.inputText!==r.text) result+=`<details><summary>Текст, переданный модели</summary><p>${esc(r.inputText)}</p></details>`;
    if (r.preparedText && r.preparedText!==r.inputText) result+=`<details><summary>Штатная подготовка текста</summary><p>${esc(r.preparedText)}</p></details>`;
    for(const kind of ['gigaam','whisper']) {
      const entries=r.asr.filter(a=>a.kind===kind);
      if(entries.length) result+=`<details><summary>Расшифровка ${kind==='gigaam'?'GigaAM':'Whisper'}</summary>${entries.map(a=>`<p>${esc(a.text||'Пустая расшифровка')}</p>${a.metrics?`<p class="muted">ASR против исходного текста: WER ${fmt(100*a.metrics.wer)}% · CER ${fmt(100*a.metrics.cer)}%${a.controlled?' · единая проверка':' · историческая проверка'}. Не оценка естественности.</p>`:''}`).join('')}</details>`;
    }
    if(!r.asr.length) result+='<details><summary>Расшифровка ASR</summary><p class="muted">Для этого файла полная расшифровка не сохранена.</p></details>';
    result+=`<details><summary>Файл и условия измерения</summary><p>${esc(r.id)}<br>${esc(r.measurementSeries||'Дата серии не записана')}<br>${r.sampleRate/1000} кГц · ${r.channels} канал(а)<br>${esc(r.timingNote||'Границы замера смотрите в исходных метаданных. У исторических проб они различаются.')}</p><p class="row-name">SHA-256: ${esc(r.sha256)}</p>${r.metadata?`<a href="${esc(r.metadata)}" target="_blank" rel="noopener">Исходные метаданные</a>`:''}</details>`;
    return result;
  }
  function content(r) {
    const measured = r.synthesisSeconds!=null;
    const time = measured?r.synthesisSeconds:r.wallSeconds;
    return `<div class="pills"><span class="pill ${r.transformed?'prepared':''}">${esc(r.preparation)}</span>${r.kind!=='sample'?`<span class="pill technical">${kindLabels[r.kind]}</span>`:''}${r.repeat?'<span class="pill">Повтор</span>':''}</div>
      ${!r.text?'<div class="warn">Исходный текст не сохранён. ASR не подменяет его.</div>':''}
      <div class="metrics"><div class="metric">${time!=null?(measured?esc(r.timeLabel):'Процесс с запуском'):'Время не измерено'}<b>${fmt(time)} <small>с</small></b></div><div class="metric">Аудио<b>${fmt(r.duration)} <small>с</small></b></div><div class="metric">RTF<b>${fmt(r.rtf)}</b></div></div>
      ${player(r)}<p class="file-id" title="${esc(r.id)}">${esc(r.name)}</p>
      <div class="actions"><button class="small" data-pin="a" data-id="${esc(r.id)}">В слот A</button><button class="small" data-pin="b" data-id="${esc(r.id)}">В слот B</button><a href="${esc(r.url)}" download>WAV ↓</a></div>
      ${r.note?`<p class="note">${esc(r.note)}</p>`:''}${details(r)}`;
  }
  function compare(rows) {
    const group=rows.filter(r=>r.phrase===state.phrase), phrase=phrases.get(state.phrase);
    $('phrase-heading').innerHTML=phrase?`<span class="eyebrow">Сравнение одной фразы</span><h2>${esc(phrase.title)}</h2><p class="source-text">${esc(phrase.text||'Исходный текст неизвестен')}</p><div class="heading-meta"><span>${new Set(group.map(r=>r.model)).size} моделей · ${group.length} вариантов</span><button id="play-sequence" class="small primary" ${group.length?'':'disabled'}>Послушать выбранные подряд</button></div>`:'';
    if(!group.length) { $('results').innerHTML='<div class="empty"><b>Для этих фильтров нет записей</b>Измените фразу, модели или тип записи.</div>'; return; }
    let output='<div class="cards">';
    for(const model of data.models) {
      const variants=group.filter(r=>r.model===model.id).sort(order); if(!variants.length)continue;
      const key=state.phrase+':'+model.id;
      let selected=variants.find(r=>r.id===state.variants.get(key))||variants[0];
      state.variants.set(key,selected.id);
      output+=`<article class="card" data-model="${model.id}"><div class="card-top"><span class="model-mark" aria-hidden="true"></span><h3>${esc(model.name)}</h3><span class="variant-count">${variants.length} вариантов</span></div><p class="feedback">Субъективные впечатления: ${esc(model.feedback)}</p><label class="variant-label">Вариант записи<select class="variant-select" data-model="${model.id}" aria-label="Вариант ${esc(model.name)}" title="${esc(selected.profile)}">${variants.map(r=>`<option value="${esc(r.id)}" ${r.id===selected.id?'selected':''}>${esc(r.profile)} · ${esc(r.name)}</option>`).join('')}</select></label><div class="card-body">${content(selected)}</div></article>`;
    }
    $('results').innerHTML=output+'</div>';
  }
  function library(rows) {
    let filtered=rows.filter(r=>state.libraryPhrase==='all'||r.phrase===state.libraryPhrase);
    filtered.sort((a,b)=>state.sort==='duration'?a.duration-b.duration:state.sort==='phrase'?(phrases.get(a.phrase).title.localeCompare(phrases.get(b.phrase).title,'ru')||a.profile.localeCompare(b.profile,'ru')):data.models.findIndex(m=>m.id===a.model)-data.models.findIndex(m=>m.id===b.model)||order(a,b));
    const pages=Math.max(1,Math.ceil(filtered.length/30)); state.page=Math.min(state.page,pages-1);
    $('phrase-heading').innerHTML=`<span class="eyebrow">Полный каталог</span><h2>${state.libraryPhrase==='all'?'Все сохранённые записи':esc(phrases.get(state.libraryPhrase)?.title)}</h2><div class="library-tools"><span class="muted">${filtered.length} из ${data.records.length} файлов · история и копии доступны в фильтре</span><label class="compact">Порядок<select id="library-sort"><option value="model" ${state.sort==='model'?'selected':''}>По модели</option><option value="phrase" ${state.sort==='phrase'?'selected':''}>По фразе</option><option value="duration" ${state.sort==='duration'?'selected':''}>По длительности</option></select></label></div>`;
    if(!filtered.length){$('results').innerHTML='<div class="empty"><b>Ничего не найдено</b>Попробуйте другие фильтры.</div>';return;}
    let output='<div class="table-wrap"><table><thead><tr><th>Модель / вариант</th><th>Фраза / файл</th><th>Тип</th><th>Аудио</th><th>Замер</th><th></th></tr></thead><tbody>';
    for(const r of filtered.slice(state.page*30,state.page*30+30)) {
      const measured=r.synthesisSeconds!=null;
      output+=`<tr><td><b>${esc(models.get(r.model).name)}</b><div class="row-profile">${esc(r.profile)}</div></td><td>${esc(phrases.get(r.phrase).title)}<div class="row-name">${esc(r.id)}</div></td><td><span class="pill ${r.transformed?'prepared':''}">${esc(kindLabels[r.kind])}</span>${r.transformed?'<div class="row-profile">Подготовленный текст</div>':''}</td><td>${fmt(r.duration)} с</td><td>${fmt(measured?r.synthesisSeconds:r.wallSeconds)} с<div class="row-profile">${measured?esc(r.timeLabel):r.wallSeconds!=null?'Процесс с запуском':'Нет замера'}</div></td><td><button class="small" data-preview="${esc(r.id)}">Слушать</button></td></tr>`;
    }
    output+='</tbody></table></div><div class="pagination"><button id="prev-page" class="small" '+(state.page===0?'disabled':'')+'>← Назад</button><span>'+(state.page+1)+' / '+pages+'</span><button id="next-page" class="small" '+(state.page===pages-1?'disabled':'')+'>Далее →</button></div>';
    $('results').innerHTML=output;
  }
  function render() {
    stopAll();
    const statistics=state.mode==='statistics';
    document.querySelector('.workspace').classList.toggle('stats-mode',statistics);
    document.querySelector('.toolbar').classList.toggle('analytics-mode',statistics);
    for(const [id,mode] of [['compare-tab','compare'],['library-tab','library'],['statistics-tab','statistics']]){
      $(id).classList.toggle('active',state.mode===mode);$(id).setAttribute('aria-pressed',state.mode===mode);
    }
    if(statistics){
      $('phrase-heading').innerHTML='<span class="eyebrow">Хронология и измерения</span><h2>Дата выхода и скорость синтеза</h2><p class="source-text">Даты конкретных проверенных версий и измеренные профили на одном ноутбуке. Ниже RTF — быстрее генерация; RTF 1 соответствует скорости воспроизведения.</p>';
      const result=TTSStatistics.render(data,state.stats,state.models);$('results').innerHTML=result.html;
      status(`${result.count} моделей с полным набором · описательное сравнение, не причинный вывод`);return;
    }
    const rows=available();
    if(state.mode==='compare'&&!rows.some(r=>r.phrase===state.phrase)&&rows.length)state.phrase=rows[0].phrase;
    phraseList(rows);
    state.mode==='compare'?compare(rows):library(rows);
    $('scope').value=state.mode==='compare'?state.comparisonScope:state.libraryScope;
    $('compare-tab').classList.toggle('active',state.mode==='compare'); $('compare-tab').setAttribute('aria-pressed',state.mode==='compare');
    $('library-tab').classList.toggle('active',state.mode==='library'); $('library-tab').setAttribute('aria-pressed',state.mode==='library');
    status(`${rows.length} подходящих файлов · одновременно играет одна запись`);
  }
  function renderSlots() {
    $('ab-dock').hidden=!state.slots.a&&!state.slots.b;
    for(const slot of ['a','b']) {
      const r=records.get(state.slots[slot]);
      $('slot-'+slot).innerHTML=r?`<div class="slot-head"><b>${slot.toUpperCase()}</b><span title="${esc(r.profile)}">${esc(models.get(r.model).name)} · ${esc(r.profile)}</span><button class="small primary" data-play-slot="${slot}">▶ С начала</button></div><div class="slot-phrase">${esc(phrases.get(r.phrase).title)}</div>${player(r)}`:`<div class="slot-empty">${slot.toUpperCase()} · выберите запись кнопкой «В слот ${slot.toUpperCase()}»</div>`;
    }
  }
  function pin(id,slot) {stopAll(); state.slots[slot]=id; renderSlots(); status(`Запись добавлена в слот ${slot.toUpperCase()}`);}
  async function play(audio, label) {
    try {audio.currentTime=0;await audio.play();status(label);}
    catch(error) {queue=[];queueActive=false;if(error.name!=='AbortError')status('Не удалось воспроизвести. Проверьте наличие WAV рядом с плеером и нажмите Play.');}
  }
  function nextInQueue() {
    if(!queueActive)return;
    const next=queue.shift(); if(!next){queueActive=false;queuedAudio=null;status('Последовательное прослушивание завершено');return;}
    queuedAudio=next;
    play(next,'По очереди: '+models.get(records.get(next.dataset.record).model).name);
  }
  document.addEventListener('play',event=>{
    if(!(event.target instanceof HTMLMediaElement))return;
    if(queueActive&&event.target!==queuedAudio){queue=[];queueActive=false;queuedAudio=null;}
    document.querySelectorAll('audio').forEach(a=>{if(a!==event.target)a.pause();});
    document.querySelectorAll('.card').forEach(c=>c.classList.toggle('listening',c.contains(event.target)));
    updatePlayer(event.target);
    status('Играет: '+(records.get(event.target.dataset.record)?.name||'запись'));
  },true);
  document.addEventListener('ended',event=>{if(event.target===queuedAudio)nextInQueue();},true);
  for(const event of ['pause','timeupdate','loadedmetadata','durationchange','ended'])document.addEventListener(event,e=>{if(e.target instanceof HTMLMediaElement)updatePlayer(e.target);},true);
  document.addEventListener('pointerdown',event=>{if(event.target.closest('.voice-player')){queue=[];queueActive=false;queuedAudio=null;}},true);
  document.addEventListener('click',async event=>{
    const toggle=event.target.closest('.player-toggle');if(!toggle)return;
    const audio=toggle.closest('.voice-player').querySelector('audio');
    if(!audio.paused){audio.pause();return;}
    try{await audio.play();}catch(error){if(error.name!=='AbortError')status('Не удалось воспроизвести WAV. Проверьте наличие аудиофайла.');}
  });
  document.addEventListener('input',event=>{
    if(!event.target.matches('.player-seek'))return;
    const audio=event.target.closest('.voice-player').querySelector('audio');
    audio.currentTime=Number(event.target.value);updatePlayer(audio);
  });
  document.addEventListener('error',event=>{if(event.target instanceof HTMLMediaElement){queue=[];queueActive=false;status('WAV недоступен: '+(event.target.dataset.record||''));}},true);
  $('model-filters').innerHTML=data.models.map(m=>`<label class="model-check"><input type="checkbox" value="${m.id}" checked><span>${esc(m.name)}</span></label>`).join('');
  $('coverage').textContent=`${data.coverage.models} моделей · ${data.coverage.wavFiles} WAV · без сервера`;
  $('model-links').innerHTML=data.models.filter(m=>m.page).map(m=>`<a href="${esc(m.page)}">${esc(m.name)} ↗</a>`).join('');
  $('model-filters').addEventListener('change',event=>{const input=event.target;input.checked?state.models.add(input.value):state.models.delete(input.value);state.page=0;render();});
  $('search').addEventListener('input',event=>{state.search=event.target.value.trim().toLocaleLowerCase('ru');state.page=0;render();});
  $('scope').addEventListener('change',event=>{state[state.mode==='compare'?'comparisonScope':'libraryScope']=event.target.value;state.page=0;render();});
  $('preparation').addEventListener('change',event=>{state.preparation=event.target.value;state.page=0;render();});
  $('compare-tab').onclick=()=>{state.mode='compare';render();}; $('library-tab').onclick=()=>{state.mode='library';state.page=0;render();};
  $('phrases').addEventListener('click',event=>{const b=event.target.closest('[data-phrase]');if(!b)return;state[state.mode==='compare'?'phrase':'libraryPhrase']=b.dataset.phrase;state.page=0;render();$('main').scrollTop=0;});
  $('main').addEventListener('change',event=>{
    const e=event.target;
    if(e.id==='stats-dataset'||e.id==='stats-backend'||e.id==='stats-sort'||e.id==='stats-exclude-loss'||e.matches('.stats-profile')){
      if(e.id==='stats-dataset')state.stats.dataset=e.value;
      if(e.id==='stats-backend')state.stats.backend=e.value;
      if(e.id==='stats-sort')state.stats.sort=e.value;
      if(e.id==='stats-exclude-loss')state.stats.excludeLoss=e.checked;
      if(e.matches('.stats-profile'))state.stats.profiles[e.dataset.statKey]=e.value;
      render();return;
    }
    if(event.target.matches('.variant-select')){stopAll();const r=records.get(event.target.value);state.variants.set(state.phrase+':'+r.model,r.id);event.target.closest('.card').querySelector('.card-body').innerHTML=content(r);}
    if(event.target.id==='library-sort'){state.sort=event.target.value;state.page=0;render();}
  });
  $('main').addEventListener('click',event=>{
    const point=event.target.closest('[data-stat-point]');
    if(point){document.getElementById('stats-row-'+point.dataset.statPoint)?.scrollIntoView({block:'center',behavior:'smooth'});return;}
    const b=event.target.closest('button');if(!b)return;
    if(b.dataset.pin)pin(b.dataset.id,b.dataset.pin);
    if(b.dataset.preview){pin(b.dataset.preview,'a');play($('slot-a').querySelector('audio'),'Прослушивание записи из каталога');}
    if(b.id==='prev-page'){state.page--;render();$('main').scrollTop=0;}
    if(b.id==='next-page'){state.page++;render();$('main').scrollTop=0;}
    if(b.id==='play-sequence'){stopAll();queue=[...document.querySelectorAll('.card audio')];queueActive=true;nextInQueue();}
  });
  $('ab-dock').addEventListener('click',event=>{const b=event.target.closest('[data-play-slot]');if(!b)return;stopAll();play($('slot-'+b.dataset.playSlot).querySelector('audio'),'Слот '+b.dataset.playSlot.toUpperCase());});
  $('clear-ab').onclick=()=>{stopAll();state.slots={a:null,b:null};renderSlots();};
  $('stop-all').onclick=()=>stopAll('Воспроизведение остановлено');
  $('statistics-tab').onclick=()=>{state.mode='statistics';render();$('main').scrollTop=0;};
  $('main').addEventListener('keydown',event=>{if(event.target.matches('[data-stat-point]')&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));}});
  $('reset').onclick=()=>{state.models=new Set(models.keys());state.search='';state.preparation='all';state.comparisonScope='sample';state.libraryScope='all';state.libraryPhrase='all';state.phrase='hardware';state.page=0;state.stats={dataset:'all6',backend:'all',sort:'newest',excludeLoss:false,profiles:{}};$('search').value='';$('preparation').value='all';document.querySelectorAll('#model-filters input').forEach(i=>i.checked=true);render();};
  $('about-button').onclick=()=>$('about').showModal(); $('close-about').onclick=()=>$('about').close();
  render();
})();
