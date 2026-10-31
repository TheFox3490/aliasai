import { useEffect, useRef } from 'react';
import type { TakeIntent } from './useTakeNavigation';

export function TakeDecisionDialog({ intent, word, hasTake, saved, busy, error, onStay, onSave, onDiscard }: {
  intent: TakeIntent; word: string; hasTake: boolean; saved: boolean; busy: boolean; error: string;
  onStay: () => void; onSave: () => void; onDiscard: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="confirm-dialog" aria-labelledby="take-decision-title" aria-describedby="take-decision-description"
    onCancel={event => { event.preventDefault(); if (!busy) onStay(); }}>
    <h2 id="take-decision-title" className="text-base font-semibold">{intent.kind === 'discard' ? 'Отбросить текущий дубль?' : saved ? 'Запись сохранена' : 'Дубль ещё не сохранён'}</h2>
    <p className="mt-3 break-words text-sm font-medium">{word || 'Запись без слова'}</p>
    <p id="take-decision-description" className="mt-2 text-sm leading-5 text-stone-600">{intent.kind === 'discard'
      ? 'Этот дубль будет удалён из окна. Для повторной попытки можно выбрать «Перезаписать».'
      : saved ? 'Можно завершить переход.' : 'Сохраните дубль в каталог, отбросьте его или вернитесь к проверке.'}</p>
    {error && <p role="alert" className="mt-3 text-xs text-red-700">{error}</p>}
    <div className="take-decision-actions">
      <button type="button" autoFocus className="desktop-button px-3" disabled={busy} onClick={onStay}>Продолжить проверку</button>
      {!saved && <button type="button" className="desktop-button px-3" disabled={busy} onClick={onDiscard}>Отбросить</button>}
      {intent.kind !== 'discard' && <button type="button" className="desktop-button restore-confirm px-3" disabled={busy || (!hasTake && !saved)} onClick={onSave}>{saved ? 'Продолжить' : 'Сохранить запись'}</button>}
    </div>
  </dialog>;
}
