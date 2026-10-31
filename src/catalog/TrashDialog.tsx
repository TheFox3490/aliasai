import { useEffect, useRef } from 'react';

export interface TrashTarget { id: string; word: string; startedAt: string; durationSeconds: number; restore: boolean }

export function TrashDialog({ target, busy, error, onCancel, onConfirm }: {
  target: TrashTarget; busy: boolean; error: string; onCancel: () => void; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="confirm-dialog" aria-labelledby="trash-title" aria-describedby="trash-description"
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id="trash-title" className="text-base font-semibold">{target.restore ? 'Восстановить запись из корзины?' : 'Переместить запись в корзину?'}</h2>
    <p className="mt-3 break-words text-sm font-medium">{target.word || 'Без слова'}</p>
    <p className="mt-1 text-xs text-stone-500">{new Date(target.startedAt).toLocaleString('ru-RU')} · {target.durationSeconds.toFixed(2)} с</p>
    <p id="trash-description" className="mt-3 text-sm leading-5 text-stone-600">{target.restore
      ? 'Запись вернётся в каталог вместе с разметкой и результатами распознавания.'
      : 'Запись исчезнет из каталога. Её можно восстановить из корзины вместе с разметкой и результатами распознавания.'}</p>
    {error && <p role="alert" className="mt-3 text-xs text-red-700">{error}</p>}
    <div className="mt-5 flex justify-end gap-2">
      <button type="button" autoFocus className="desktop-button px-3" disabled={busy} onClick={onCancel}>Отмена</button>
      <button type="button" className={`desktop-button ${target.restore ? 'restore-confirm' : 'trash-confirm'} px-3`} disabled={busy} onClick={onConfirm}>
        {target.restore ? busy ? 'Восстанавливаем…' : 'Восстановить' : busy ? 'Перемещаем…' : 'Переместить'}
      </button>
    </div>
  </dialog>;
}
