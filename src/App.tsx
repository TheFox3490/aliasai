import { useEffect, useLayoutEffect, useState } from 'react';
import { useRecorder } from './audio/useRecorder';
import { useCatalog } from './catalog/useCatalog';
import { CatalogView } from './catalog/CatalogView';
import { CollectionContext, useCollection } from './catalog/CollectionContext';
import { EvaluationView } from './catalog/EvaluationView';
import { AudioPlayer } from './audio/AudioPlayer';

function actualSetting(value: boolean | string | undefined) {
  return value === undefined ? 'н/д' : typeof value === 'string' ? value : value ? 'вкл.' : 'выкл.';
}

function recordingCount(count: number) {
  const last = count % 10;
  const lastTwo = count % 100;
  const noun = last === 1 && lastTwo !== 11 ? 'запись' : last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? 'записи' : 'записей';
  return `${count} ${noun}`;
}

export function App() {
  const [view, setView] = useState<'record' | 'catalog' | 'evaluation'>('record');
  const [changingView, setChangingView] = useState(false);
  const collection = useCollection();
  const recorder = useRecorder(view === 'record' && !collection.creating, { word: collection.word, sessionId: collection.sessionId || null });
  const catalog = useCatalog();
  const { preferences, phase, active, take } = recorder;
  const [playbackUrl, setPlaybackUrl] = useState('');
  const locked = phase !== 'off';
  const busy = ['opening', 'stopping', 'saving'].includes(phase);
  const recording = phase === 'recording';
  const missing = preferences.deviceId !== 'default' && !recorder.devices.some(device => device.deviceId === preferences.deviceId);
  const memoryTake = view === 'record' ? take : null;
  const playbackBytes = memoryTake?.wav ?? catalog.audioBytes;
  const playbackPath = memoryTake?.saved?.wavPath ?? (!memoryTake ? catalog.detail?.wavPath : undefined);
  const playbackDuration = memoryTake ? (memoryTake.wav.byteLength - 44) / 2 / memoryTake.metadata.audioContextSampleRate : catalog.detail?.durationSeconds;
  const captureBusy = ['opening', 'recording', 'stopping', 'saving'].includes(phase);
  const navigationDisabled = captureBusy || !!(take && !take.saved) || changingView || catalog.closing;

  useLayoutEffect(() => {
    if (!playbackBytes) { setPlaybackUrl(''); return; }
    const buffer = playbackBytes instanceof ArrayBuffer ? playbackBytes : new Uint8Array(playbackBytes).buffer;
    const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
    setPlaybackUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [playbackBytes]);

  useEffect(() => {
    if (catalog.loadingDetail) recorder.audio.current?.pause();
  }, [catalog.loadingDetail]);

  useEffect(() => {
    if (take?.saved) void catalog.onSaved(take.saved.id).catch(() => recorder.setNotice('WAV сохранён, но список каталога не обновился. Нажмите «Обновить» во вкладке «Каталог».'));
  }, [take?.saved?.id, catalog.onSaved]);

  async function changeView(next: 'record' | 'catalog' | 'evaluation') {
    if (next === view || navigationDisabled) return;
    setChangingView(true);
    try { await catalog.flush(); recorder.audio.current?.pause(); setView(next); }
    catch { /* Keep the editor visible with its save error and unsaved text. */ }
    finally { setChangingView(false); }
  }

  async function openFolder() {
    try { await window.aliasAI.openRecordingsFolder(); }
    catch { recorder.setNotice('Не удалось открыть папку записей. Путь к WAV указан под записью.'); }
  }

  const phaseLabel = recording ? 'Запись' : phase === 'opening' ? 'Подключение'
    : phase === 'saving' ? 'Сохранение' : phase === 'stopping' ? 'Завершение'
    : active ? 'Микрофон включён' : 'Микрофон выключен';

  return (
    <main className="app-shell">
      <header className="app-toolbar" data-app-toolbar>
        <span className="text-base font-semibold tracking-tight">AliasAI<span className="text-teal-700">.</span></span>
        <span className="toolbar-divider" />
        <h1 className="sr-only">AliasAI — запись и разметка аудио</h1>
        <nav role="tablist" aria-label="Рабочая область" className="view-tabs">
          <button role="tab" aria-selected={view === 'record'} disabled={navigationDisabled} onClick={() => void changeView('record')}>Запись</button>
          <button role="tab" aria-selected={view === 'catalog'} disabled={navigationDisabled} onClick={() => void changeView('catalog')}>Каталог</button>
          <button role="tab" aria-selected={view === 'evaluation'} disabled={navigationDisabled} onClick={() => void changeView('evaluation')}>Оценка</button>
        </nav>
        <span className="ml-auto text-xs text-stone-500">{recordingCount(catalog.totalAll)}</span>
      </header>

      {view === 'record' ? <div className="workspace">
        <section aria-label="Настройки микрофона" className="input-panel" data-sidebar>
          <label className="block text-xs font-semibold text-stone-600">Микрофон
            <select aria-label="Микрофон" title={active?.label} value={preferences.deviceId} disabled={locked}
              onChange={event => recorder.setPreferences({ ...preferences, deviceId: event.target.value })}
              className="desktop-select mt-2 w-full">
              <option value="default">Системный по умолчанию</option>
              {missing && <option value={preferences.deviceId}>Сохранённый микрофон недоступен</option>}
              {recorder.devices.filter(device => device.deviceId && device.deviceId !== 'default').map((device, index) => (
                <option key={device.deviceId} value={device.deviceId}>{device.label || `Микрофон ${index + 1}`}</option>
              ))}
            </select>
          </label>
          <div className="mt-2 flex gap-2">
            <button className="desktop-button px-2.5" disabled={locked} onClick={() => void recorder.refreshDevices()}>Обновить</button>
            <button className="desktop-button min-w-0 flex-1 px-2" disabled={busy}
              onClick={() => locked ? recorder.disconnect() : void recorder.connect()}>
              {phase === 'opening' ? 'Подключаем…' : locked ? 'Выключить микрофон' : 'Включить микрофон'}
            </button>
          </div>

          <fieldset className="processing-options" disabled={locked}>
            <legend className="text-xs font-semibold text-stone-600">Обработка звука</legend>
            {([
              ['noiseSuppression', 'Шумоподавление'], ['autoGainControl', 'Автогромкость'], ['echoCancellation', 'Эхоподавление'],
            ] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-sm text-stone-700">
                <input type="checkbox" checked={preferences[key]}
                  onChange={event => recorder.setPreferences({ ...preferences, [key]: event.target.checked })}
                  className="size-3.5 accent-teal-800" />{label}
              </label>
            ))}
          </fieldset>

          <label className="limit-row text-sm text-stone-700">Лимит записи
            <select aria-label="Лимит записи" value={preferences.limitSeconds} disabled={locked}
              onChange={event => recorder.setPreferences({ ...preferences, limitSeconds: Number(event.target.value) as 15 | 20 })}
              className="desktop-select w-20">
              <option value={15}>15 с</option><option value={20}>20 с</option>
            </select>
          </label>

          <div className="capture-details">
            <p className="font-medium text-stone-600">{active ? `${active.sampleRate} Гц · Моно · PCM16` : 'WAV · Моно · PCM16'}</p>
            <p title="Фактические настройки Chromium: шумоподавление, автогромкость, эхоподавление">
              {active ? `ШП ${actualSetting(active.settings.noiseSuppression)} · АГ ${actualSetting(active.settings.autoGainControl)} · ЭХ ${actualSetting(active.settings.echoCancellation)}` : 'Параметры появятся при подключении'}
            </p>
          </div>
          <p className="input-hint">Для смены устройства и настроек выключите микрофон.</p>
        </section>

        <section aria-label="Запись объяснения" className="recording-panel" data-recording-pane>
          <div className="flex shrink-0 items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Запись по удержанию</h2>
            <span className={`phase-indicator ${recording ? 'text-red-700' : 'text-stone-500'}`}>
              <span className={`size-1.5 rounded-full ${recording ? 'bg-red-600' : active ? 'bg-teal-700' : 'bg-stone-400'}`} />{phaseLabel}
            </span>
          </div>

          <CollectionContext state={collection} disabled={captureBusy} />
          <div className="recording-controls">
            <div className="meter-group">
              <div className="flex items-center justify-between gap-3 text-xs text-stone-500">
                <span className="min-w-0 truncate" title={active?.label}>{active?.label || 'Вход не подключён'}</span>
                <span className="shrink-0">{recorder.meter.peak >= 0.99 ? 'Перегрузка' : 'Уровень'}</span>
              </div>
              <meter aria-label="Уровень микрофона" min={0} max={1} value={Math.min(1, recorder.meter.rms * 4)} className="mt-1 block h-2 w-full" />
            </div>

            <div className="recording-timer" aria-label="Длительность записи">
              <span className={recording ? 'text-red-700' : 'text-stone-800'}>{recording ? recorder.elapsed.toFixed(1) : '0.0'}</span>
              <span className="timer-limit">/ {preferences.limitSeconds} с</span>
            </div>

            <button data-ptt aria-label="Удерживайте для записи"
              disabled={!['ready', 'recording'].includes(phase) || !!(take && !take.saved) || collection.creating}
              onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); recorder.begin(`pointer:${event.pointerId}`); }}
              onPointerUp={event => recorder.release('released', `pointer:${event.pointerId}`)}
              onPointerCancel={event => recorder.release('blur', `pointer:${event.pointerId}`)}
              onLostPointerCapture={event => recorder.release('released', `pointer:${event.pointerId}`)}
              className={`ptt-button ${recording ? 'bg-red-700' : 'bg-teal-800 hover:bg-teal-900'}`}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-6 shrink-0">
                <rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
              </svg>
              <span>{recording ? 'Идёт запись — отпустите для завершения' : phase === 'saving' ? 'Сохраняем…' : phase === 'stopping' ? 'Завершаем запись…' : 'Удерживайте для записи'}</span>
              <kbd className="ptt-key">Пробел</kbd>
            </button>
          </div>

          <p role="status" className="recording-notice">{recorder.notice}</p>
        </section>
      </div> : view === 'catalog' ? <CatalogView catalog={catalog} onTrashed={recorder.forgetTake} /> : <EvaluationView sessions={collection.sessions} onPlay={id => void catalog.select(id)} />}

      <section aria-label="Последняя запись" className="playback-dock" data-playback-dock>
        <div className="playback-heading">
          <h2 className="shrink-0 text-xs font-semibold text-stone-600">{view !== 'record' ? 'Выбранная запись' : 'Последняя запись'}</h2>
          {playbackBytes && <span className="shrink-0 font-mono text-xs text-stone-500">{playbackDuration?.toFixed(2)} с · {Math.round(playbackBytes.byteLength / 1024)} КБ</span>}
          {memoryTake && !memoryTake.saved && <button disabled={busy} onClick={recorder.retrySave} className="desktop-button ml-auto px-3">Повторить сохранение</button>}
          <button onClick={() => void openFolder()} className="folder-button ml-auto">Открыть папку записей</button>
        </div>
        <AudioPlayer audio={recorder.audio} src={playbackUrl} duration={playbackDuration ?? 0} available={!!playbackBytes}
          blocked={recording || catalog.loadingDetail} onPlay={() => { if (recording || catalog.loadingDetail) recorder.audio.current?.pause(); }} />
        <p className="recording-path" title={playbackBytes ? playbackPath : undefined}>{playbackBytes ? playbackPath || 'Запись в памяти — ожидает сохранения' : '\u00a0'}</p>
        {!playbackBytes && <p className={`playback-empty ${catalog.audioError ? 'text-red-700' : ''}`}>{catalog.audioError || (catalog.loadingDetail ? 'Открываем аудио…' : 'Здесь появится плеер после первой записи.')}</p>}
      </section>

      <footer className="app-statusbar">
        <span className="truncate">{view === 'evaluation' ? 'WER/CER по проверенным эталонам · отчёты сохраняются в SQLite' : view === 'catalog' ? catalog.saving ? 'Сохранение разметки…' : 'Разметка хранится в SQLite · WAV остаётся исходным' : active ? 'Вход подключён' : 'Ожидание подключения микрофона'}</span>
        <span className="shrink-0">ASR: Whisper small · CPU</span>
      </footer>
    </main>
  );
}
