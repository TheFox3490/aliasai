// Actual file:// renderer, local media and user flows, using the existing Electron.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {createHash}=require('node:crypto');
const root = path.resolve(__dirname, '../..');
app.setPath('userData', path.join(root, 'artifacts/tts-gallery-profile'));
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const output = path.join(root, 'artifacts/tts-gallery');
fs.mkdirSync(output, {recursive:true});
const expected=JSON.parse(fs.readFileSync(path.join(root,'docs/research/2026-11-04-tts-gallery.json'),'utf8'));
const expectedCount=expected.records.length;
const targetHtml=process.argv[2] || path.join(root,'audio-examples/comparison/index.html');
check(expectedCount>244 && expected.analysis.cohorts.profiles.length===28,'Completed research inventory required');
for(const p of expected.analysis.cohorts.profiles) check(Object.values(p.records).every(Boolean),'Incomplete canonical profile: '+p.id);
let win;
const errors = [];
async function js(fn, ...args) {
  return win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
}
function check(value, message) {if(!value)throw new Error(message);}
app.whenReady().then(async()=>{
  try {
    win = new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    win.webContents.on('console-message', event=>{if(event.level==='error')errors.push(event.message);});
    await win.loadFile(targetHtml);
    const initial = await js(()=>({catalog:JSON.parse(document.querySelector('#catalog-data').textContent).records.length,
      cards:document.querySelectorAll('.card').length, overflow:document.documentElement.scrollWidth>innerWidth,
      heading:document.querySelector('main h2').textContent}));
    check(await js(()=>{const d=JSON.parse(document.querySelector('#catalog-data').textContent);const full=d.analysis.datasets.find(x=>x.id==='all6').profiles.filter(p=>p.complete);return full.filter(p=>p.id.startsWith('cohort/')).length===28&&full.filter(p=>p.id.startsWith('cohort/')).every(p=>p.quality.length===2&&p.quality.every(q=>q.count===6));}),'All core profiles need six texts and both full-WAV ASR checks');
    check(initial.catalog===expectedCount && initial.cards>=5 && !initial.overflow && initial.heading.includes('RTX'), 'Initial comparison / inventory failed');
    check(await js(()=>document.querySelector('[data-model="qwen06"] audio').dataset.record.includes('vulkan-all')),'Qwen numeric comparison must default to the model-and-decoder Vulkan profile');
    await win.webContents.capturePage().then(img=>fs.writeFileSync(path.join(output,'comparison.png'),img.toPNG()));
    await js(()=>document.querySelector('[data-phrase="short"]').click());
    check(await js(()=>document.querySelectorAll('.card').length===8),'Shared short phrase must expose all eight models');
    check(await js(()=>{const summaries=[...document.querySelectorAll('.card details summary')];const a=summaries.find(x=>x.textContent.includes('Расшифровка'));a.click();return a.parentElement.textContent.includes('WER')&&a.parentElement.textContent.includes('CER');}),'ASR spoiler must expose text-distance diagnostics');
    await js(()=>{const player=document.querySelector('.card .voice-player');player.querySelector('audio').muted=true;player.querySelector('.player-toggle').click();});
    await sleep(350);
    check(await js(()=>!document.querySelector('.card audio').paused),'Visible SVG play button must work');
    await js(()=>document.querySelector('.card .player-toggle').click());
    check(await js(()=>document.querySelector('.card audio').paused),'Visible pause button must work');
    await js(()=>{const seek=document.querySelector('.card .player-seek');seek.value='1.2';seek.dispatchEvent(new Event('input',{bubbles:true}));});
    check(await js(()=>Math.abs(document.querySelector('.card audio').currentTime-1.2)<.1),'Seek slider must move audio position');
    await js(()=>{
      const select=document.querySelector('.variant-select[data-model="qwen06"]');
      select.value=select.options[select.options.length-1].value;select.dispatchEvent(new Event('change',{bubbles:true}));
      document.querySelector('[data-model="omni"] [data-pin="a"]').click();
      document.querySelector('[data-model="vox"] [data-pin="b"]').click();
      document.querySelectorAll('#ab-dock audio').forEach(a=>a.muted=true);
      document.querySelector('[data-play-slot="a"]').click();
    });
    await sleep(600);
    check(await js(()=>!document.querySelector('#slot-a audio').paused),'Slot A must actually play');
    await js(()=>document.querySelector('[data-play-slot="b"]').click());
    await sleep(500);
    check(await js(()=>document.querySelector('#slot-a audio').paused&&!document.querySelector('#slot-b audio').paused),'A/B must stop the previous audio');
    await js(()=>document.querySelector('#stop-all').click());
    check(await js(()=>[...document.querySelectorAll('audio')].every(a=>a.paused)),'Stop all failed');
    await win.webContents.capturePage().then(img=>fs.writeFileSync(path.join(output,'ab.png'),img.toPNG()));
    await js(()=>{document.querySelectorAll('.card audio').forEach(a=>a.muted=true);document.querySelector('#play-sequence').click();});
    await sleep(250);
    check(await js(()=>!document.querySelector('.card audio').paused),'Sequential playback must start');
    await js(()=>{const a=document.querySelector('.card audio');a.currentTime=a.duration-.04;});
    await sleep(400);
    check(await js(()=>document.querySelectorAll('.card audio')[0].paused&&!document.querySelectorAll('.card audio')[1].paused),'Queue must advance to the next model');
    await js(()=>{const a=document.querySelectorAll('.card audio')[2];a.currentTime=0;a.play();});
    await sleep(200);
    await js(()=>{const a=document.querySelectorAll('.card audio')[2];a.currentTime=a.duration-.04;});
    await sleep(400);
    check(await js(()=>[...document.querySelectorAll('audio')].every(a=>a.paused)),'Manual playback must cancel the previous queue');
    await js(()=>{document.querySelector('#clear-ab').click();document.querySelector('#library-tab').click();});
    check(await js(()=>document.querySelectorAll('tbody tr').length===30&&document.querySelector('#phrase-heading').textContent.includes(String(JSON.parse(document.querySelector('#catalog-data').textContent).records.length)+' из '+String(JSON.parse(document.querySelector('#catalog-data').textContent).records.length))),'Library must expose the entire inventory');
    await js(()=>document.querySelector('#next-page').click());
    check(await js(()=>document.querySelector('.pagination').textContent.includes('2 / '+Math.ceil(JSON.parse(document.querySelector('#catalog-data').textContent).records.length/30))),'Library pagination failed');
    await js(()=>{const s=document.querySelector('#scope');s.value='chunk';s.dispatchEvent(new Event('change',{bubbles:true}));});
    check(await js(()=>document.querySelectorAll('tbody tr').length===13),'All thirteen streaming chunks must be available separately');
    await js(()=>{const s=document.querySelector('#scope');s.value='copy';s.dispatchEvent(new Event('change',{bubbles:true}));});
    check(await js(()=>document.querySelectorAll('tbody tr').length===6),'All six working copies must be available');
    await js(()=>{
      document.querySelector('#reset').click();
      const p=document.querySelector('#preparation');p.value='prepared';p.dispatchEvent(new Event('change',{bubbles:true}));
    });
    check(await js(()=>document.querySelectorAll('tbody tr').length>0&&[...document.querySelectorAll('tbody tr')].every(r=>r.textContent.includes('Подготовленный'))),'Prepared input filter failed');
    await js(()=>{
      document.querySelector('#reset').click();
      const s=document.querySelector('#search');s.value='03-compass-serena';s.dispatchEvent(new Event('input',{bubbles:true}));
    });
    check(await js(()=>document.querySelectorAll('tbody tr').length===1&&document.querySelector('tbody').textContent.includes('serena')),'Filename search failed');
    await js(()=>{document.querySelector('#reset').click();document.querySelector('#statistics-tab').click();});
    check(await js(()=>document.querySelector('#stats-dataset').value==='all6'),'Full six-text dataset must be the default, including after reset');
    check(await js(()=>document.querySelectorAll('.analytics-table tbody tr').length===8&&document.querySelectorAll('.plot-point').length===8),'Date/speed overview must include all eight measured models');
    check(await js(()=>document.querySelector('.analytics-table tbody tr').textContent.includes('15.10.2026')),'Chronology must start with the tested Silero version');
    check(await js(()=>{
      const m=TTSStatistics;
      return m.spearman([1,2,3],[3,2,1])===-1&&Math.abs(m.spearman([1,1,2],[1,2,3])-Math.sqrt(3)/2)<1e-12&&m.spearman([1,1,1],[1,2,3])===null;
    }),'Spearman must handle descending data, ties and constant dates');
    await sleep(200);
    await win.webContents.capturePage().then(img=>fs.writeFileSync(path.join(output,'dates-speed.png'),img.toPNG()));
    await js(()=>{document.querySelector('#main').scrollTop=260;});await sleep(200);
    await win.webContents.capturePage().then(img=>fs.writeFileSync(path.join(output,'dates-speed-chart.png'),img.toPNG()));
    await js(()=>{document.querySelector('#main').scrollTop=0;});
    await js(()=>{const s=document.querySelector('#stats-backend');s.value='cpu';s.dispatchEvent(new Event('change',{bubbles:true}));});
    check(await js(()=>document.querySelectorAll('.plot-point').length===8&&document.querySelectorAll('.missing-profile').length===0),'CPU chart must not substitute Vulkan or incomplete samples');
    await js(()=>{document.querySelector('#stats-exclude-loss').click();});
    check(await js(()=>document.querySelectorAll('.plot-point').length===7),'Silero content-loss exclusion must update correlation cohort');
    await js(()=>{
      document.querySelector('#reset').click();const s=document.querySelector('.stats-profile[data-stat-model="omni"]');
      s.value=[...s.options].find(o=>o.value.includes('n32')).value;s.dispatchEvent(new Event('change',{bubbles:true}));
    });
    check(await js(()=>document.querySelector('#stats-row-omni .stats-profile').value.includes('n32')&&document.querySelector('#stats-row-omni').textContent.includes(JSON.parse(document.querySelector('#catalog-data').textContent).analysis.datasets.find(d=>d.id==='all6').profiles.find(p=>p.id===document.querySelector('#stats-row-omni .stats-profile').value).medianRtf.toLocaleString('ru-RU',{maximumFractionDigits:3,minimumFractionDigits:3}))),'Changing an explicit profile must update measured median RTF');
    await js(()=>{const s=document.querySelector('#stats-dataset');s.value='numbers2';s.dispatchEvent(new Event('change',{bubbles:true}));});
    check(await js(()=>document.querySelectorAll('.plot-point').length===8),'Number cohort must include the new Silero measurements');
    await js(()=>{const s=document.querySelector('#stats-dataset');s.value='speech4';s.dispatchEvent(new Event('change',{bubbles:true}));});
    check(await js(()=>document.querySelectorAll('.plot-point').length===8),'Four-phrase comparison must include completed Omni/Qwen1.7B profiles');
    await js(()=>{document.querySelector('#reset').click();const s=document.querySelector('#stats-sort');s.value='speed';s.dispatchEvent(new Event('change',{bubbles:true}));});
    check(await js(()=>document.querySelector('.analytics-table tbody tr').textContent.includes('Silero')),'Speed sorting failed');
    const decoded = await js(async()=>{
      const data=JSON.parse(document.querySelector('#catalog-data').textContent);
      const player=document.createElement('audio');player.preload='metadata';player.muted=true;document.body.append(player);
      let count=0;
      try {
        for(const row of data.records) {
          await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(new Error('Media metadata timeout: '+row.id)),5000);
            player.onloadedmetadata=()=>{clearTimeout(timer);Math.abs(player.duration-row.duration)<.05?resolve():reject(new Error('Wrong duration: '+row.id));};
            player.onerror=()=>{clearTimeout(timer);reject(new Error('Cannot decode '+row.id));};
            player.src=row.url;player.load();
          });
          count++;
        }
      } finally {player.remove();}
      return count;
    });
    check(decoded===expectedCount,'All WAVs must decode via file://');
    await js(()=>{document.querySelector('#reset').click();document.querySelector('#compare-tab').click();});
    await win.setContentSize(1100,760); await sleep(500);
    check(await js(()=>document.documentElement.scrollWidth<=innerWidth),'1100px horizontal overflow');
    await win.webContents.capturePage().then(img=>fs.writeFileSync(path.join(output,'compact.png'),img.toPNG()));
    await js(()=>document.querySelector('#statistics-tab').click());await sleep(100);
    check(await js(()=>document.documentElement.scrollWidth<=innerWidth),'Statistics overflow at 1100px');
    await win.webContents.capturePage().then(img=>fs.writeFileSync(path.join(output,'dates-speed-compact.png'),img.toPNG()));
    check(errors.length===0,'Renderer errors: '+errors.join('\n'));
    fs.writeFileSync(path.join(output,'checks.json'),JSON.stringify({targetHtml,htmlSha256:createHash('sha256').update(fs.readFileSync(targetHtml)).digest('hex'),fileProtocol:true,inventory:initial.catalog,decodedMedia:decoded,
      sharedPhraseModels:8,visiblePlayPause:true,seeking:true,abPlayback:true,exclusivePlayback:true,stopAll:true,sequentialPlayback:true,manualPlaybackCancelsQueue:true,library:true,pagination:true,chunkFilter:13,copyFilter:6,
      preparedFilter:true,search:true,dateSpeedRanking:true,spearmanTies:true,backendCohorts:true,explicitProfiles:true,commonTextCohorts:true,viewports:[[1440,1000],[1100,760]],rendererErrors:errors},null,2));
    console.log(`Gallery smoke passed: ${decoded} decoded WAVs; 28 complete six-text profiles; eight models; A/B playback, filters, pagination, compact layout.`);
    app.exit(0);
  } catch(error) {console.error(error);app.exit(1);}
});
