(() => {
  'use strict';
  const esc = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = (n,digits=2) => Number.isFinite(n)?n.toLocaleString('ru-RU',{maximumFractionDigits:digits,minimumFractionDigits:digits}):'—';
  const utc = date => Date.parse(date+'T00:00:00Z');
  const dateLabel = date => new Date(utc(date)).toLocaleDateString('ru-RU',{timeZone:'UTC'});
  function ranks(values) {
    const sorted=values.map((value,index)=>({value,index})).sort((a,b)=>a.value-b.value), result=[];
    for(let i=0;i<sorted.length;){let end=i+1;while(end<sorted.length&&sorted[end].value===sorted[i].value)end++;
      for(let j=i;j<end;j++)result[sorted[j].index]=(i+1+end)/2;i=end;}
    return result;
  }
  function spearman(x,y) {
    if(x.length!==y.length||x.length<3)return null;
    const a=ranks(x),b=ranks(y),mean=(x.length+1)/2;
    let xy=0,xx=0,yy=0;
    for(let i=0;i<a.length;i++){xy+=(a[i]-mean)*(b[i]-mean);xx+=(a[i]-mean)**2;yy+=(b[i]-mean)**2;}
    return xx&&yy?xy/Math.sqrt(xx*yy):null;
  }
  function select(data,state,modelIds) {
    const dataset=data.analysis.datasets.find(d=>d.id===state.dataset)||data.analysis.datasets[0];
    const releases=data.analysis.releases.models;
    const rows=data.models.filter(m=>modelIds.has(m.id)).map(model=>{
      const possible=dataset.profiles.filter(p=>p.model===model.id&&(state.backend==='all'||p.backend.toLowerCase()===state.backend));
      const complete=possible.filter(p=>p.complete&&(!state.excludeLoss||!p.contentLoss)).sort((a,b)=>a.medianRtf-b.medianRtf||a.id.localeCompare(b.id));
      const key=dataset.id+':'+state.backend+':'+model.id;
      const profile=complete.find(p=>p.id===state.profiles[key])||complete[0]||null;
      const note=!profile?(state.excludeLoss&&possible.some(p=>p.complete&&p.contentLoss)?'Исключено подтверждённое пропускание текста':`Нет полного набора (${Math.max(0,...possible.map(p=>p.count))}/${dataset.cases.length})`):'';
      return {model,release:releases[model.id],profile,possible:complete,key,note};
    });
    const speed=rows.filter(r=>r.profile).sort((a,b)=>a.profile.medianRtf-b.profile.medianRtf);
    const distinctSpeeds=[...new Set(speed.map(r=>r.profile.medianRtf))];
    const dates=[...new Set(rows.map(r=>r.release.date))].sort().reverse();
    for(const row of rows){row.dateRank=dates.indexOf(row.release.date)+1;row.speedRank=row.profile?distinctSpeeds.indexOf(row.profile.medianRtf)+1:null;}
    const rho=spearman(speed.map(r=>utc(r.release.date)),speed.map(r=>r.profile.medianRtf));
    rows.sort((a,b)=>state.sort==='speed'?(a.profile?.medianRtf??Infinity)-(b.profile?.medianRtf??Infinity)||a.model.name.localeCompare(b.model.name):
      (state.sort==='oldest'?1:-1)*a.release.date.localeCompare(b.release.date)||a.model.name.localeCompare(b.model.name));
    return {rows,dataset,rho,count:speed.length};
  }
  function chart(rows) {
    const points=rows.filter(r=>r.profile);if(!points.length)return '<div class="empty">Для выбранных условий нет полного набора измерений.</div>';
    const w=1040,h=360,left=78,right=38,top=35,bottom=57;
    let minDate=Math.min(...points.map(p=>utc(p.release.date))),maxDate=Math.max(...points.map(p=>utc(p.release.date)));
    const datePad=Math.max(86400000*7,(maxDate-minDate)*.04);minDate-=datePad;maxDate+=datePad;
    const minLog=Math.min(-1,Math.floor(Math.log10(Math.min(...points.map(p=>p.profile.medianRtf)))));
    const maxLog=Math.max(1,Math.ceil(Math.log10(Math.max(...points.map(p=>p.profile.medianRtf)))));
    const x=t=>left+(utc(t)-minDate)/(maxDate-minDate)*(w-left-right);
    const y=v=>top+(maxLog-Math.log10(v))/(maxLog-minLog)*(h-top-bottom);
    let out=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Дата проверенной версии и медианный RTF; ниже быстрее. Круг — CPU, ромб — Vulkan."><rect x="${left}" y="${y(1)}" width="${w-left-right}" height="${h-bottom-y(1)}" fill="#edf6ee"/>`;
    for(let power=minLog;power<=maxLog;power++){
      const value=10**power,py=y(value);
      out+=`<line x1="${left}" x2="${w-right}" y1="${py}" y2="${py}" stroke="${power===0?'#70a68a':'#dce4de'}" ${power===0?'stroke-dasharray="6 4"':''}/><text x="${left-12}" y="${py+4}" text-anchor="end">${value.toLocaleString('ru-RU')}</text>`;
    }
    for(let i=0;i<=5;i++){
      const t=minDate+(maxDate-minDate)*i/5,px=left+(w-left-right)*i/5;
      out+=`<text x="${px}" y="${h-bottom+23}" text-anchor="middle">${new Date(t).toLocaleDateString('ru-RU',{month:'2-digit',year:'numeric',timeZone:'UTC'})}</text>`;
    }
    out+=`<text x="${left}" y="16">RTF · логарифмическая шкала · ниже быстрее</text><text x="${w-right}" y="${h-10}" text-anchor="end">Дата конкретной версии / публикации</text><text x="${w-right-7}" y="${y(1)+17}" text-anchor="end" fill="#59846a">Быстрее воспроизведения</text>`;
    for(const row of points){
      const px=x(row.release.date),py=y(row.profile.medianRtf),fill=row.profile.contentLoss?'#ac7b29':row.profile.backend==='Vulkan'?'#6c6aa0':'#14655c';
      const rightSide=px>w-220,anchor=rightSide?'end':'start',dx=rightSide?-13:13;
      const label=`${row.model.name}: ${dateLabel(row.release.date)}, RTF ${fmt(row.profile.medianRtf)}, ${row.profile.label}${row.profile.contentLoss?'. Потеря латинских слов':''}`;
      out+=`<g class="plot-point" tabindex="0" role="button" aria-label="${esc(label)}" data-stat-point="${row.model.id}"><title>${esc(label)}</title>`;
      out+=row.profile.backend==='Vulkan'?`<path d="M${px} ${py-7}l7 7-7 7-7-7z" fill="${fill}"/>`:`<circle cx="${px}" cy="${py}" r="6" fill="${fill}"/>`;
      out+=`<text x="${px+dx}" y="${py-8}" text-anchor="${anchor}" fill="#334c40">${esc(row.model.name)}${row.profile.contentLoss?' *':''}</text></g>`;
    }
    return out+'</svg>';
  }
  function render(data,state,modelIds) {
    const result=select(data,state,modelIds),{rows,dataset,rho,count}=result;
    let html=`<div class="analytics-controls"><label class="compact">Общий набор фраз<select id="stats-dataset">${data.analysis.datasets.map(d=>`<option value="${d.id}" ${d.id===dataset.id?'selected':''}>${esc(d.title)}</option>`).join('')}</select></label><label class="compact">Вычисления<select id="stats-backend"><option value="all" ${state.backend==='all'?'selected':''}>CPU + Vulkan</option><option value="cpu" ${state.backend==='cpu'?'selected':''}>Только CPU</option><option value="vulkan" ${state.backend==='vulkan'?'selected':''}>Только Vulkan</option></select></label><label class="compact">Порядок таблицы<select id="stats-sort"><option value="newest" ${state.sort==='newest'?'selected':''}>Дата: новее</option><option value="oldest" ${state.sort==='oldest'?'selected':''}>Дата: старее</option><option value="speed" ${state.sort==='speed'?'selected':''}>Скорость: быстрее</option></select></label><label class="analytics-check"><input type="checkbox" id="stats-exclude-loss" ${state.excludeLoss?'checked':''}>Исключить Silero с потерей слов/чисел</label></div>`;
    html+=`<div class="analytics-summary"><div><span class="eyebrow">Связь даты и скорости</span><b>ρ Спирмена: ${rho==null?'—':fmt(rho,3)}</b><small>${count} моделей с полным набором · ${dataset.cases.length} фразы на профиль</small>${rho==null?'<small>Нужны хотя бы 3 модели и различия по датам и RTF.</small>':''}</div><p>Отрицательное ρ: более новые версии быстрее в этой выборке. Положительное: медленнее. Равные даты учитываются как совпавшие ранги. Это описательная связь, без вывода о причинности.</p></div>`;
    html+=`<div class="analytics-chart">${chart(rows)}<div class="chart-legend"><span>● CPU</span><span>◆ Vulkan</span><span class="loss-color">* Потеря слов: скорость не равна полному озвучиванию</span></div></div>`;
    html+='<p class="analytics-note">Выбран самый быстрый из измеренных профилей с полным набором фраз. Вариант можно сменить в каждой строке. Медиана считается по RTF отдельных WAV, без повторов и подготовленного ввода. Первый запрос не вырезан; голоса, точность, движки и фон ноутбука различались.</p>';
    html+='<div class="table-wrap analytics-table"><table><thead><tr><th>Новизна</th><th>Модель / дата</th><th>Измеренный профиль</th><th>Скорость<br>место / RTF</th><th>Медианы, с<br>синтез / аудио</th><th>Пояснения и исходники</th></tr></thead><tbody>';
    for(const row of rows){
      const p=row.profile;
      const quality=p?.quality?.length?`<details><summary>Проверка текста двумя ASR</summary>${p.quality.map(q=>`<p>${esc(q.engine==='gigaam'?'GigaAM':'Whisper')} · ${q.count}/${dataset.cases.length} фраз<br>WER ${fmt(q.wer*100)}% · CER ${fmt(q.cer*100)}%</p>`).join('')}<p class="muted">Расхождение с исходным текстом. Числа не переписываются. Не оценка акцента и естественности; полные расшифровки — в карточках WAV.</p></details>`:'';
      html+=`<tr id="stats-row-${row.model.id}" ${p?'':'class="missing-profile"'}><td>№${row.dateRank}</td><td><b>${esc(row.model.name)}</b><div class="release-date">${dateLabel(row.release.date)}</div><div class="row-profile">${esc(row.release.version)}</div></td><td>${p?`<select class="stats-profile" data-stat-model="${row.model.id}" data-stat-key="${esc(row.key)}" aria-label="Профиль скорости ${esc(row.model.name)}">${row.possible.map(profile=>`<option value="${esc(profile.id)}" ${p.id===profile.id?'selected':''}>RTF ${fmt(profile.medianRtf)} · ${esc(profile.label)}</option>`).join('')}</select><div class="row-profile">${p.count}/${dataset.cases.length} фраз · ${esc(p.timeLabels.join(' / '))}</div>`:esc(row.note)}</td><td>${p?`<b>№${row.speedRank}</b> · ${fmt(p.medianRtf,3)}<div class="row-profile">${fmt(p.rangeRtf[0],3)}–${fmt(p.rangeRtf[1],3)}</div>`:'—'}</td><td>${p?`${fmt(p.medianSynthesisSeconds)} / ${fmt(p.medianAudioSeconds)}`:'—'}</td><td>${quality}${p?.contentLoss?`<p class="warn">${esc(p.warning)}</p>`:''}<details><summary>Дата и первоисточник</summary><p>${esc(row.release.event)}. ${esc(row.release.note)}</p><a href="${esc(row.release.source)}" target="_blank" rel="noopener">${esc(row.release.sourceTitle)} ↗</a>${row.release.secondarySources.map(s=>`<p><a href="${esc(s)}" target="_blank" rel="noopener">Дополнительный первоисточник ↗</a></p>`).join('')}</details>${p?`<details><summary>Все измерения профиля</summary>${p.measurements.map(m=>`<p>${esc(data.phrases.find(c=>c.id===m.phrase)?.title||m.phrase)}<br>${esc(m.series||'Серия не записана')}<br>${fmt(m.seconds)} с / ${fmt(m.audioSeconds)} с · RTF ${fmt(m.rtf,3)}<br><button class="small" data-preview="${esc(m.id)}">Слушать WAV</button></p>`).join('')}</details>`:''}</td></tr>`;
    }
    html+='</tbody></table></div><details class="analytics-method"><summary>Как рассчитано сравнение и что оно не доказывает</summary>'+data.analysis.methodology.map(t=>`<p>${esc(t)}</p>`).join('')+`<p>${esc(data.analysis.releases.policy)} Даты сверены ${dateLabel(data.analysis.releases.checkedOn)}. База замеров: Intel i7-1355U, Iris Xe, Windows; это не сравнение на дискретной GPU.</p></details>`;
    return {html,count,rho};
  }
  globalThis.TTSStatistics={render,select,ranks,spearman};
})();
