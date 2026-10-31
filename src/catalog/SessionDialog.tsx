import { useEffect, useRef, useState } from 'react';
import type { RecordingSession } from '../../shared/catalog';
import { errorText } from './useCatalog';

export function SessionDialog({ session, onCancel, onSaved }: {
  session: RecordingSession | null; onCancel: () => void; onSaved: (session: RecordingSession) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), nameInput = useRef<HTMLInputElement>(null), submitting = useRef(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [updateMatchingConditions, setUpdateMatchingConditions] = useState(false);
  useEffect(() => { dialog.current?.showModal(); nameInput.current?.select(); }, []);
  return <dialog ref={dialog} className="session-dialog" onCancel={event => { event.preventDefault(); if (!submitting.current) onCancel(); }} aria-label={session ? 'Редактирование сессии' : 'Новая сессия'}>
    <form onChange={() => setError('')} onSubmit={event => {
      event.preventDefault(); if (submitting.current) return;
      const data = new FormData(event.currentTarget);
      const fields = { name: String(data.get('name')), conditions: String(data.get('conditions')), speaker: String(data.get('speaker')) };
      submitting.current = true; setBusy(true); setError('');
      const job = session ? window.aliasAI.updateSession({ ...fields, id: session.id,
        expected: { name: session.name, conditions: session.conditions, speaker: session.speaker }, updateMatchingConditions }).then(result => result.session)
        : window.aliasAI.createSession(fields);
      void job.then(onSaved).catch(err => setError(errorText(err))).finally(() => { submitting.current = false; setBusy(false); });
    }}>
      <h2 className="mb-3 text-base font-semibold">{session ? 'Редактировать сессию' : 'Новая сессия записи'}</h2>
      <fieldset disabled={busy} className="flex flex-col gap-3">
        <label className="annotation-label">Название<input ref={nameInput} autoFocus className="desktop-input" name="name" aria-label="Название сессии" required maxLength={120} defaultValue={session?.name ?? new Date().toLocaleString('ru-RU')} /></label>
        <label className="annotation-label">Говорящий<input className="desktop-input" name="speaker" aria-label="Говорящий" maxLength={120} defaultValue={session?.speaker ?? ''} placeholder="Имя или условный код" /></label>
        <label className="annotation-label">Общие условия<textarea className="reference-text h-20" name="conditions" aria-label="Общие условия" maxLength={4000} defaultValue={session?.conditions ?? ''} placeholder="Помещение, шум, расстояние до микрофона…" /></label>
        {session ? <>
          <p className="text-xs leading-4 text-stone-500">Название и говорящий обновятся у всех записей сессии. Старые отчёты оценки сохранят свои данные.</p>
          <label className="flex items-start gap-2 text-xs leading-4 text-stone-600"><input className="mt-0.5 shrink-0" type="checkbox" aria-label="Обновить общие условия существующих записей" checked={updateMatchingConditions} onChange={event => setUpdateMatchingConditions(event.target.checked)} />Обновить общие условия уже сделанных записей</label>
          <p className="text-[11px] leading-4 text-stone-500">{updateMatchingConditions ? 'Обновятся записи с прежними общими условиями, включая корзину. Индивидуальные правки условий сохранятся.' : 'Условия изменятся только для новых записей. У уже сделанных записей они останутся прежними.'}</p>
        </> : <p className="text-xs text-stone-500">Условия копируются в каждую запись; затем их можно уточнить в каталоге.</p>}
        {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        <div className="flex justify-end gap-2"><button type="button" className="desktop-button px-3" onClick={onCancel}>Отмена</button><button className="desktop-button px-3">{busy ? 'Сохраняем…' : session ? 'Сохранить изменения' : 'Создать сессию'}</button></div>
      </fieldset>
    </form>
  </dialog>;
}
