import { useEffect, useRef, useState } from 'react';
import type { RecordingSession } from '../../shared/catalog';
import { errorText } from './useCatalog';

export function useCollection() {
  const [sessions, setSessions] = useState<RecordingSession[]>([]);
  const [sessionId, setSessionId] = useState(() => localStorage.getItem('aliasai.session') || '');
  const [word, setWord] = useState('');
  const [withoutWord, setWithoutWordState] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void window.aliasAI.listSessions().then(setSessions).catch(err => setError(errorText(err))); }, []);
  return { sessions, sessionId, word, setWord, withoutWord,
    setWithoutWord: (value: boolean) => { setWithoutWordState(value); if (value) setWord(''); },
    clearWord: () => { setWord(''); setWithoutWordState(false); },
    creating, setCreating, error,
    choose: (id: string) => { setSessionId(id); try { localStorage.setItem('aliasai.session', id); } catch { /* Optional preference. */ } },
    created: (session: RecordingSession) => { setSessions(current => [session, ...current]); setSessionId(session.id); setWord(''); setWithoutWordState(false); setCreating(false); try { localStorage.setItem('aliasai.session', session.id); } catch { /* Optional preference. */ } },
  };
}

export function CollectionContext({ state, disabled }: { state: ReturnType<typeof useCollection>; disabled: boolean }) {
  const session = state.sessions.find(item => item.id === state.sessionId);
  return <div className="collection-context">
    <label className="annotation-label">Слово до записи
      <input aria-label="Слово до записи" className="desktop-input" maxLength={200} disabled={disabled || state.withoutWord} value={state.word} onChange={event => state.setWord(event.target.value)} placeholder={state.withoutWord ? 'Свободная речь' : 'Введите слово'} />
    </label>
    <label className="annotation-label">Сессия
      <select aria-label="Сессия записи" className="desktop-select w-full" disabled={disabled} value={state.sessionId} onChange={event => state.choose(event.target.value)}>
        <option value="">Без сессии</option>
        {state.sessions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    <button className="desktop-button self-end px-2" disabled={disabled} onClick={() => state.setCreating(true)}>Новая</button>
    <label className="col-span-3 flex items-center gap-2 text-xs text-stone-600"><input aria-label="Запись без слова" type="checkbox" checked={state.withoutWord} disabled={disabled} onChange={event => state.setWithoutWord(event.target.checked)} />Запись без слова</label>
    <p className="col-span-3 truncate text-[11px] text-stone-500" title={session ? `${session.speaker} · ${session.conditions}` : ''}>{state.error || (session ? [session.speaker, session.conditions].filter(Boolean).join(' · ') || 'Условия не указаны' : 'Общие условия можно задать один раз в новой сессии.')}</p>
    {state.creating && <SessionDialog onCancel={() => state.setCreating(false)} onCreated={state.created} />}
  </div>;
}

function SessionDialog({ onCancel, onCreated }: { onCancel: () => void; onCreated: (session: RecordingSession) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="session-dialog" onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }} aria-label="Новая сессия">
    <form onSubmit={event => {
      event.preventDefault(); const data = new FormData(event.currentTarget); setBusy(true);
      void window.aliasAI.createSession({ name: String(data.get('name')), conditions: String(data.get('conditions')), speaker: String(data.get('speaker')) })
        .then(onCreated).catch(err => setError(errorText(err))).finally(() => setBusy(false));
    }}>
      <h2 className="mb-3 text-base font-semibold">Новая сессия записи</h2>
      <fieldset disabled={busy} className="flex flex-col gap-3">
        <label className="annotation-label">Название<input className="desktop-input" name="name" aria-label="Название сессии" required maxLength={120} defaultValue={new Date().toLocaleString('ru-RU')} /></label>
        <label className="annotation-label">Говорящий<input className="desktop-input" name="speaker" aria-label="Говорящий" maxLength={120} placeholder="Имя или условный код" /></label>
        <label className="annotation-label">Общие условия<textarea className="reference-text h-20" name="conditions" aria-label="Общие условия" maxLength={4000} placeholder="Помещение, шум, расстояние до микрофона…" /></label>
        <p className="text-xs text-stone-500">Условия копируются в каждую запись; затем их можно уточнить в каталоге.</p>
        {error && <p role="status" className="text-xs text-red-700">{error}</p>}
        <div className="flex justify-end gap-2"><button type="button" className="desktop-button px-3" onClick={onCancel}>Отмена</button><button className="desktop-button px-3">Создать сессию</button></div>
      </fieldset>
    </form>
  </dialog>;
}
