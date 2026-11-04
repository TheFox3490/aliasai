import { useEffect, useLayoutEffect, useState } from 'react';
import { useRecorder } from './audio/useRecorder';
import { useCatalog, errorText } from './catalog/useCatalog';
import { CatalogView } from './catalog/CatalogView';
import { useCollection } from './catalog/CollectionContext';
import { SessionDialog } from './catalog/SessionDialog';
import type { RecordingSession } from '../shared/catalog';
import { EvaluationView } from './catalog/EvaluationView';
import { AudioPlayer } from './audio/AudioPlayer';
import { RecordingPanel } from './audio/RecordingPanel';
import { TakeDecisionDialog } from './audio/TakeDecisionDialog';
import { useTakeNavigation } from './audio/useTakeNavigation';
import type { WorkspaceView } from './audio/useTakeNavigation';
import { DialogueView } from './dialogue/DialogueView';
import { PttKeySelect } from './audio/PttKeySelect';
import { SynthesisView } from './synthesis/SynthesisView';
import { ModelsView } from './synthesis/ModelsView';
import { defaultProfiles } from '../shared/model-profiles';
import type { ModelProfile } from '../shared/model-profiles';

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
  const [view, setView] = useState<WorkspaceView>('record');
  const [studioOpened, setStudioOpened] = useState(false);
  const [profiles, setProfiles] = useState<ModelProfile[]>(defaultProfiles);
  const refreshProfiles = () => { void window.aliasAI.listModelProfiles?.().then(setProfiles).catch(() => {}); };
  useEffect(refreshProfiles, []);
  const collection = useCollection();
  const recorder = useRecorder(view === 'record' && !collection.dialogOpen);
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
  async function saveCurrentTake() {
    const saved = await recorder.saveTake();
    if (!saved) return false;
    try { await catalog.onSaved(saved.id); }
    catch { recorder.setNotice('Запись сохранена, но каталог не обновился. Нажмите «Обновить» в каталоге.'); }
    return true;
  }
  function nextWord() { recorder.reset(); collection.clearWord(); }
  const takeNavigation = useTakeNavigation({ recorder, save: saveCurrentTake, discard: nextWord, flush: catalog.flush, changeView: next => {
    if (next === 'synthesis') setStudioOpened(true);
    setView(next);
  } });
  const navigationDisabled = captureBusy || takeNavigation.busy || catalog.closing || collection.opening;

  async function editSession(id: string) {
    if (collection.opening || collection.dialogOpen || captureBusy) return;
    collection.setOpening(true);
    try {
      await catalog.flush();
      const sessions = await collection.refresh();
      const session = sessions.find(item => item.id === id);
      if (!session) throw new Error('Сессия не найдена.');
      collection.setEditing(session);
    } catch (error) { collection.setError(errorText(error)); }
    finally { collection.setOpening(false); }
  }
  function sessionSaved(session: RecordingSession) {
    collection.saved(session);
    if (catalog.detail?.sessionId === session.id) void catalog.discard();
    else catalog.refresh();
  }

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

  const studioView = view === 'synthesis' || view === 'models';
  useEffect(() => { if (view === 'dialogue' || studioView) { recorder.disconnect(); recorder.audio.current?.pause(); } }, [view, studioView]);

  function changeView(next: WorkspaceView) {
    if (next !== view && !navigationDisabled) takeNavigation.requestView(next);
  }

  async function openFolder() {
    try { await window.aliasAI.openRecordingsFolder(); }
    catch { recorder.setNotice('Не удалось открыть папку записей. Путь к WAV указан под записью.'); }
  }

  return (
    <main className={`app-shell ${view === 'dialogue' || studioView ? 'app-shell-dialogue' : ''}`}>
      <header className="app-toolbar" data-app-toolbar>
        <span className="text-base font-semibold tracking-tight">AliasAI<span className="text-teal-700">.</span></span>
        <span className="toolbar-divider" />
        <h1 className="sr-only">AliasAI — запись и разметка аудио</h1>
        <nav role="tablist" aria-label="Рабочая область" className="view-tabs">
          <button role="tab" aria-selected={view === 'record'} disabled={navigationDisabled} onClick={() => void changeView('record')}>Запись</button>
          <button role="tab" aria-selected={view === 'catalog'} disabled={navigationDisabled} onClick={() => void changeView('catalog')}>Каталог</button>
          <button role="tab" aria-selected={view === 'evaluation'} disabled={navigationDisabled} onClick={() => void changeView('evaluation')}>Оценка</button>
          <button role="tab" aria-selected={view === 'dialogue'} disabled={navigationDisabled} onClick={() => void changeView('dialogue')}>Диалог</button>
          <button role="tab" aria-selected={view === 'synthesis'} disabled={navigationDisabled} onClick={() => void changeView('synthesis')}>Синтез</button>
          <button role="tab" aria-selected={view === 'models'} disabled={navigationDisabled} onClick={() => void changeView('models')}>Модели</button>
        </nav>
        <span className="ml-auto text-xs text-stone-500">{recordingCount(catalog.totalAll)}</span>
      </header>

      {studioOpened && <SynthesisView profiles={profiles} active={view === 'synthesis'} />}
      {view === 'dialogue' ? <DialogueView profiles={profiles} /> : view === 'synthesis' ? null : view === 'models' ? <ModelsView profiles={profiles} onSaved={refreshProfiles} /> : view === 'record' ? <div className="workspace">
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

          <PttKeySelect recorder={recorder} />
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

        <RecordingPanel recorder={recorder} collection={collection} onSave={() => void saveCurrentTake()}
          onDiscard={takeNavigation.requestDiscard} onNext={nextWord} onEditSession={id => void editSession(id)} />
      </div> : view === 'catalog' ? <CatalogView profiles={profiles} catalog={catalog} sessions={collection.sessions} onTrashed={recorder.forgetTake} onEditSession={id => void editSession(id)} /> : <EvaluationView profiles={profiles} sessions={collection.sessions} onPlay={id => void catalog.select(id)} />}

      {view !== 'dialogue' && !studioView && <section aria-label="Последняя запись" className="playback-dock" data-playback-dock>
        <div className="playback-heading">
          <h2 className="shrink-0 text-xs font-semibold text-stone-600">{view !== 'record' ? 'Выбранная запись' : memoryTake && !memoryTake.saved ? 'Дубль на проверке' : 'Последняя сохранённая'}</h2>
          {playbackBytes && <span className="shrink-0 font-mono text-xs text-stone-500">{playbackDuration?.toFixed(2)} с · {Math.round(playbackBytes.byteLength / 1024)} КБ</span>}
          <button onClick={() => void openFolder()} className="folder-button ml-auto">Открыть папку записей</button>
        </div>
        <AudioPlayer audio={recorder.audio} src={playbackUrl} duration={playbackDuration ?? 0} available={!!playbackBytes}
          blocked={recording || catalog.loadingDetail} onPlay={() => { if (recording || catalog.loadingDetail) recorder.audio.current?.pause(); }} />
        <p className="recording-path" title={playbackBytes ? playbackPath : undefined}>{playbackBytes ? playbackPath || 'Дубль в окне — ещё не сохранён' : '\u00a0'}</p>
        {!playbackBytes && <p className={`playback-empty ${catalog.audioError ? 'text-red-700' : ''}`}>{catalog.audioError || (catalog.loadingDetail ? 'Открываем аудио…' : 'Здесь появится плеер после первой записи.')}</p>}
      </section>}

      <footer className="app-statusbar">
        <span className="truncate">{view === 'dialogue' ? 'Голосовой диалог · озвучка по настройкам диалога' : view === 'synthesis' ? 'История синтеза сохраняется автоматически' : view === 'models' ? 'Локальные и облачные подключения' : view === 'evaluation' ? 'WER/CER по проверенным эталонам · отчёты сохраняются в SQLite' : view === 'catalog' ? catalog.saving ? 'Сохранение разметки…' : 'Разметка хранится в SQLite · WAV остаётся исходным' : recorder.hasPendingTake() ? 'Дубль ожидает сохранения или перезаписи' : active ? 'Вход подключён' : 'Ожидание подключения микрофона'}</span>
        <span className="shrink-0">{view === 'dialogue' || studioView ? 'AliasAI' : 'Локальные ASR · CPU'}</span>
      </footer>
      {takeNavigation.intent && <TakeDecisionDialog intent={takeNavigation.intent} word={recorder.preparedContext?.word ?? ''}
        hasTake={!!take} saved={!!take?.saved} busy={takeNavigation.busy || captureBusy} error={takeNavigation.error}
        onStay={takeNavigation.stay} onSave={takeNavigation.saveAndProceed} onDiscard={takeNavigation.discardAndProceed} />}
      {(collection.creating || collection.editing) && <SessionDialog key={collection.editing?.id ?? 'new'} session={collection.editing}
        onCancel={() => { collection.setCreating(false); collection.setEditing(null); }} onSaved={sessionSaved} />}
    </main>
  );
}
