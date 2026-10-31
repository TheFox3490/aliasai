import { useEffect, useState } from 'react';
import type { RecordingSession } from '../../shared/catalog';
import { errorText } from './useCatalog';

export function useCollection() {
  const [sessions, setSessions] = useState<RecordingSession[]>([]);
  const [sessionId, setSessionId] = useState(() => localStorage.getItem('aliasai.session') || '');
  const [word, setWord] = useState('');
  const [withoutWord, setWithoutWordState] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<RecordingSession | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void window.aliasAI.listSessions().then(setSessions).catch(err => setError(errorText(err))); }, []);
  return { sessions, sessionId, word, setWord, withoutWord,
    setWithoutWord: (value: boolean) => { setWithoutWordState(value); if (value) setWord(''); },
    clearWord: () => { setWord(''); setWithoutWordState(false); },
    creating, setCreating, editing, setEditing, opening, setOpening, error, setError,
    dialogOpen: creating || !!editing || opening,
    refresh: async () => { const current = await window.aliasAI.listSessions(); setSessions(current); return current; },
    choose: (id: string) => { setSessionId(id); try { localStorage.setItem('aliasai.session', id); } catch { /* Optional preference. */ } },
    saved: (session: RecordingSession) => {
      setError('');
      if (editing) { setSessions(current => current.map(item => item.id === session.id ? session : item)); setEditing(null); }
      else { setSessions(current => [session, ...current]); setSessionId(session.id); setWord(''); setWithoutWordState(false); setCreating(false); try { localStorage.setItem('aliasai.session', session.id); } catch { /* Optional preference. */ } }
    },
  };
}

export function CollectionContext({ state, disabled, onEdit }: { state: ReturnType<typeof useCollection>; disabled: boolean; onEdit: (id: string) => void }) {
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
    <div className="flex self-end gap-1">
      <button className="desktop-button px-2" disabled={disabled} onClick={() => state.setCreating(true)}>Новая</button>
      <button className="desktop-button catalog-icon-button" disabled={disabled || !session} aria-label="Редактировать сессию" title="Редактировать выбранную сессию" aria-haspopup="dialog" onClick={() => session && onEdit(session.id)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m15 4 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14z" /></svg>
      </button>
    </div>
    <label className="col-span-3 flex items-center gap-2 text-xs text-stone-600"><input aria-label="Запись без слова" type="checkbox" checked={state.withoutWord} disabled={disabled} onChange={event => state.setWithoutWord(event.target.checked)} />Запись без слова</label>
    <p className="col-span-3 truncate text-[11px] text-stone-500" title={session ? `${session.speaker} · ${session.conditions}` : ''}>{state.error || (session ? [session.speaker, session.conditions].filter(Boolean).join(' · ') || 'Условия не указаны' : 'Общие условия можно задать один раз в новой сессии.')}</p>
  </div>;
}
