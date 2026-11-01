import type { RecorderState } from './useRecorder';
import { CollectionContext, useCollection } from '../catalog/CollectionContext';

export function RecordingPanel({ recorder, collection, onSave, onDiscard, onNext, onEditSession }: {
  recorder: RecorderState; collection: ReturnType<typeof useCollection>;
  onSave: () => void; onDiscard: () => void; onNext: () => void; onEditSession: (id: string) => void;
}) {
  const { step, phase, take, active } = recorder;
  const busy = ['opening','recording','stopping','saving'].includes(phase);
  const recording = phase === 'recording';
  const session = collection.sessions.find(item => item.id === recorder.preparedContext?.sessionId);
  const contextWord = recorder.preparedContext?.word || 'Запись без слова';
  const titles = { prepare: '1 · Подготовка', armed: '2 · Запись', review: '3 · Проверка дубля', saved: 'Дубль сохранён' };
  const duration = take ? (take.wav.byteLength - 44) / 2 / take.metadata.audioContextSampleRate : 0;
  return <section aria-label="Запись объяснения" className="recording-panel" data-recording-pane data-take-step={step}>
    <header className="take-step-heading">
      <h2 className="text-sm font-semibold">{titles[step]}</h2>
      <span className={`phase-indicator ${recording ? 'text-red-700' : 'text-stone-500'}`}>
        <span className={`size-1.5 rounded-full ${recording ? 'bg-red-600' : active ? 'bg-teal-700' : 'bg-stone-400'}`} />
        {recording ? 'Записываем' : phase === 'saving' ? 'Сохраняем' : phase === 'opening' ? 'Подключение' : active ? 'Микрофон включён' : 'Микрофон выключен'}
      </span>
    </header>
    {step === 'prepare' ? <CollectionContext state={collection} disabled={busy || collection.opening} onEdit={onEditSession} /> : <div className="take-context-summary">
      <p className="truncate text-base font-semibold" title={contextWord}>{contextWord}</p>
      <p className="truncate text-xs text-stone-500" title={[session?.name, session?.speaker, session?.conditions].filter(Boolean).join(' · ')}>{session?.name || 'Без сессии'}{session?.speaker ? ` · ${session.speaker}` : ''}</p>
    </div>}
    <div className="take-stage-content">
      {(step === 'prepare' || step === 'armed') && <div className="meter-group">
        <div className="flex items-center justify-between gap-3 text-xs text-stone-500"><span className="min-w-0 truncate" title={active?.label}>{active?.label || 'Вход не подключён'}</span><span className="shrink-0">{recorder.meter.peak >= .99 ? 'Высокий пик' : 'Уровень'}</span></div>
        <meter aria-label="Уровень микрофона" min={0} max={1} value={Math.min(1, recorder.meter.rms * 4)} className="mt-1 block h-2 w-full" />
      </div>}
      {step === 'prepare' && <>
        <p className="take-guidance">{active ? 'Проверьте слово и сессию. После подготовки станет доступна запись.' : 'Включите микрофон, затем подготовьте запись.'}</p>
        <button className="desktop-button take-primary" disabled={phase !== 'ready' || (!collection.withoutWord && !collection.word.trim()) || collection.dialogOpen}
          onClick={() => recorder.prepare({ word: collection.word, sessionId: collection.sessionId || null }, collection.withoutWord)}>Готов к записи</button>
      </>}
      {step === 'armed' && <>
        <div className="recording-timer" aria-label="Длительность записи"><span className={recording ? 'text-red-700' : 'text-stone-800'}>{recording ? recorder.elapsed.toFixed(1) : '0.0'}</span><span className="timer-limit">/ {recorder.preferences.limitSeconds} с</span></div>
        <button data-ptt aria-label="Удерживайте для записи" disabled={!['ready','recording'].includes(phase)}
          onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); recorder.begin(`pointer:${event.pointerId}`); }}
          onPointerUp={event => recorder.release('released', `pointer:${event.pointerId}`)}
          onPointerCancel={event => recorder.release('blur', `pointer:${event.pointerId}`)}
          onLostPointerCapture={event => recorder.release('released', `pointer:${event.pointerId}`)}
          className={`ptt-button ${recording ? 'bg-red-700' : 'bg-teal-800 hover:bg-teal-900'}`}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-6 shrink-0"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" /></svg>
          <span>{recording ? 'Идёт запись — отпустите' : phase === 'stopping' ? 'Завершаем дубль…' : 'Удерживайте для записи'}</span><kbd className="ptt-key">{recorder.pttKeyLabel}</kbd>
        </button>
        {!recorder.hasPendingTake() && <button className="take-link" disabled={busy} onClick={recorder.reset}>Изменить подготовку</button>}
      </>}
      {step === 'review' && <>
        <div className="take-review-message"><p className="text-lg font-semibold">Дубль готов · {duration.toFixed(2)} с</p><p className="take-guidance">Прослушайте запись в плеере внизу. В каталог она попадёт после сохранения.</p></div>
        <div className="take-review-actions">
          <button className="desktop-button take-primary" disabled={busy} onClick={onSave}>{recorder.saveError ? 'Повторить сохранение' : 'Сохранить запись'}</button>
          <button className="desktop-button px-3" disabled={busy} onClick={recorder.retake}>Перезаписать</button>
          <button className="desktop-button px-3" disabled={busy} onClick={onDiscard}>Отбросить</button>
        </div>
      </>}
      {step === 'saved' && <>
        <div className="take-review-message"><p className="text-lg font-semibold text-teal-800">Запись сохранена</p><p className="take-guidance">{duration.toFixed(2)} с · доступна в каталоге</p></div>
        <div className="take-saved-actions"><button className="desktop-button take-primary" disabled={busy} onClick={onNext}>Следующее слово</button><button className="desktop-button px-3" disabled={busy} onClick={recorder.retake}>Ещё дубль этого слова</button></div>
      </>}
    </div>
    <p role="status" className={`recording-notice ${recorder.saveError ? 'text-red-700' : ''}`}>{recorder.notice}</p>
  </section>;
}
