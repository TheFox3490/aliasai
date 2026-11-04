import type { CatalogState } from './useCatalog';
import type { ReferenceStatus, RecordingSession } from '../../shared/catalog';
import { useRef, useState } from 'react';
import type { ModelProfile } from '../../shared/model-profiles';
import { AsrView } from './AsrView';
import { TrashDialog } from './TrashDialog';
import type { TrashTarget } from './TrashDialog';

const statusLabels: Record<ReferenceStatus, string> = { draft: 'Черновик', verified: 'Проверено по аудио', excluded: 'Исключено из оценки' };
const date = (value: string) => new Date(value).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function CatalogView({ profiles, catalog, sessions, onTrashed, onEditSession }: { profiles: ModelProfile[]; catalog: CatalogState; sessions: RecordingSession[]; onTrashed?: (id: string) => void; onEditSession: (id: string) => void }) {
  const [mode, setMode] = useState<'reference' | 'asr'>('reference');
  const [trashTarget, setTrashTarget] = useState<TrashTarget | null>(null);
  const [confirming, setConfirming] = useState(false);
  const confirmationPending = useRef(false);
  const [confirmError, setConfirmError] = useState('');
  const { detail, form } = catalog;
  const disabled = catalog.closing || !!detail?.deletedAt;

  async function confirmTrash() {
    if (!trashTarget || confirmationPending.current) return;
    confirmationPending.current = true;
    setConfirming(true); setConfirmError('');
    try {
      const id = await catalog.moveToTrash(trashTarget.id);
      if (id) { onTrashed?.(id); setTrashTarget(null); }
      else setConfirmError(trashTarget.restore ? 'Не удалось восстановить запись. Попробуйте ещё раз.' : 'Не удалось переместить запись. Попробуйте ещё раз.');
    } finally { confirmationPending.current = false; setConfirming(false); }
  }
  return <div className="workspace catalog-workspace" aria-busy={catalog.loadingDetail}>
    <section aria-label="Список записей" className="catalog-sidebar">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Записи <span className="font-normal text-stone-400">{catalog.total}</span></h2>
        <button className="desktop-button px-2" aria-disabled={catalog.loading} onClick={() => { if (!catalog.loading) catalog.refresh(); }}>Обновить</button>
      </div>
      <div className="editor-modes mt-2" aria-label="Раздел каталога" inert={catalog.loadingDetail}>
        <button aria-pressed={!catalog.trash} onClick={() => void catalog.changeTrash(false)}>Каталог</button>
        <button aria-pressed={catalog.trash} onClick={() => void catalog.changeTrash(true)}>Корзина ({catalog.trashTotal})</button>
      </div>
      <input aria-label="Поиск записей" type="search" maxLength={300} placeholder="Слово, текст, условия…" value={catalog.search} disabled={catalog.closing}
        onChange={event => catalog.setSearch(event.target.value)} className="desktop-input mt-2" />
      <div className="catalog-filters" role="group" aria-label="Фильтры каталога" inert={catalog.loadingDetail}>
        <select aria-label="Фильтр сессии" title={sessions.find(session => session.id === catalog.sessionFilter)?.name || (catalog.sessionFilter === '__none__' ? 'Записи без сессии' : 'Все сессии')}
          value={catalog.sessionFilter} onChange={event => catalog.setSessionFilter(event.target.value)} className="desktop-select w-full">
          <option value="">Все сессии</option><option value="__none__">Без сессии</option>
          {sessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
        </select>
        <select aria-label="Фильтр разметки" value={catalog.filter} onChange={event => catalog.setFilter(event.target.value as ReferenceStatus | 'all')} className="desktop-select w-full">
          <option value="all">Любая разметка</option>
          {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {catalog.warnings.length > 0 && <p className="catalog-import-warning" title={catalog.warnings.join('\n')}>Не добавлены файлы: {catalog.warnings.length}. Подробности — при наведении.</p>}
      <div className="catalog-list" aria-label="Записи каталога">
        {catalog.items.map(item => <button key={item.id} data-recording-id={item.id} aria-pressed={detail?.id === item.id}
          disabled={catalog.loadingDetail || catalog.closing} onClick={() => void catalog.select(item.id)}
          className={`catalog-item ${detail?.id === item.id ? 'catalog-item-selected' : ''}`}>
          <span className="block truncate text-sm font-medium" title={item.word || item.id}>{item.word || 'Без слова'}</span>
          <span className="mt-1 flex justify-between gap-2 text-xs text-stone-500"><span>{date(item.startedAt)}</span><span>{item.durationSeconds.toFixed(2)} с</span></span>
          <span className={`mt-1 block text-[10px] ${item.referenceStatus === 'verified' ? 'text-teal-700' : 'text-stone-400'}`}>{statusLabels[item.referenceStatus]}</span>
        </button>)}
        {!catalog.items.length && <p className="p-3 text-xs leading-5 text-stone-500">{catalog.loading ? 'Загрузка…' : catalog.sessionFilter || catalog.filter !== 'all' || catalog.search.trim() ? 'По выбранным фильтрам записей нет.' : catalog.trash ? 'Корзина пуста.' : catalog.totalAll ? 'По этому фильтру записей нет.' : 'Сделайте первую запись во вкладке «Запись».'}</p>}
      </div>
      {catalog.items.length < catalog.total && <button className="desktop-button shrink-0" disabled={catalog.loading} onClick={catalog.loadMore}>Загрузить ещё ({catalog.items.length} / {catalog.total})</button>}
    </section>

    <section aria-label="Разметка записи" className="annotation-panel" inert={catalog.loadingDetail}>
      {detail ? <>
        <header className="annotation-heading flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="block truncate text-xs font-medium text-stone-600">{date(detail.startedAt)} · {detail.durationSeconds.toFixed(2)} с · {detail.sampleRate} Гц</span>
            <span className="block truncate text-[11px] text-stone-400" title={detail.microphoneLabel}>{detail.microphoneLabel}</span>
          </div>
          <div className="editor-modes" aria-label="Тип текста">
            <button aria-pressed={mode === 'reference'} onClick={() => setMode('reference')}>Эталон</button>
            <button aria-pressed={mode === 'asr'} disabled={disabled} onClick={() => void catalog.flush().then(() => setMode('asr')).catch(() => undefined)}>ASR</button>
          </div>
        </header>
        <div className="flex shrink-0 items-center gap-2 text-xs text-stone-500">
          <span className="min-w-0 flex-1 truncate" title={`${detail.sessionName} · ${detail.speaker}`}>{detail.deletedAt ? 'В корзине · аудио и история сохранены' : detail.sessionName || 'Без сессии'}</span>
          {detail.sessionId && <button className="desktop-button catalog-icon-button" aria-label="Редактировать сессию" title={`Редактировать сессию «${detail.sessionName}»`} aria-haspopup="dialog"
            disabled={catalog.loadingDetail || catalog.saving || catalog.closing} onClick={() => onEditSession(detail.sessionId!)}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m15 4 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14z" /></svg>
          </button>}
          <button className={`desktop-button catalog-icon-button ${detail.deletedAt ? '' : 'trash-trigger'}`} disabled={catalog.loadingDetail || catalog.saving || catalog.closing}
            aria-label={detail.deletedAt ? 'Восстановить запись' : 'Переместить в корзину'} title={detail.deletedAt ? 'Восстановить запись' : 'Переместить в корзину'}
            aria-haspopup="dialog"
            onClick={() => {
              setConfirmError(''); setTrashTarget({ id: detail.id, word: form.word, startedAt: detail.startedAt, durationSeconds: detail.durationSeconds, restore: !!detail.deletedAt });
            }}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              {detail.deletedAt ? <><path d="M3 10a9 9 0 1 1 2 8M3 4v6h6" /><path d="M12 7v5l3 2" /></> : <><path d="M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" /></>}
            </svg>
          </button>
        </div>
        {mode === 'asr' && catalog.error && <p role="status" className="shrink-0 text-xs text-red-700">{catalog.error}</p>}
        {mode === 'asr' && !detail.deletedAt ? <AsrView profiles={profiles} detail={detail} canUseDraft={!form.referenceText.trim() && !disabled}
          onUseDraft={text => { catalog.updateForm({ referenceText: text, referenceStatus: 'draft' }); setMode('reference'); }} /> : <>
        <fieldset disabled={disabled} className="annotation-fields">
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <label className="annotation-label">Объясняемое слово
              <input aria-label="Объясняемое слово" value={form.word} maxLength={200} onChange={event => catalog.updateForm({ word: event.target.value })} className="desktop-input" placeholder="Можно заполнить позже" />
            </label>
            <label className="annotation-label">Условия записи
              <input aria-label="Условия записи" value={form.conditions} maxLength={4000} onChange={event => catalog.updateForm({ conditions: event.target.value })} className="desktop-input" placeholder="Например: аудитория, разговоры" />
            </label>
          </div>
          <label className="reference-field annotation-label">Эталонная расшифровка
            <textarea aria-label="Эталонная расшифровка" value={form.referenceText} maxLength={30000}
              onChange={event => catalog.updateForm({ referenceText: event.target.value })} className="reference-text"
              placeholder="Запишите то, что действительно слышно в аудио. Неразборчивые места отмечайте явно." />
          </label>
          <div className="annotation-actions">
            <select aria-label="Статус разметки" value={form.referenceStatus} onChange={event => catalog.updateForm({ referenceStatus: event.target.value as ReferenceStatus })} className="desktop-select min-w-0 flex-1">
              {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            {catalog.saveError && <button className="desktop-button px-3" disabled={catalog.saving} onClick={() => void catalog.flush().catch(() => undefined)}>Повторить</button>}
            {catalog.saveError && catalog.isDirty && <button className="desktop-button px-3" disabled={catalog.saving}
              aria-label="Отменить изменения" title="Отбросить несохранённые изменения и загрузить разметку из SQLite"
              onClick={() => void catalog.discard()}>Отменить</button>}
          </div>
        </fieldset>
        <p role="status" className={`annotation-message ${catalog.saveError || catalog.error ? 'text-red-700' : 'text-stone-500'}`}>
          {catalog.error || (catalog.closing ? 'Сохраняем разметку перед закрытием…' : catalog.saving ? 'Сохраняем разметку…' : catalog.saveMessage)}
        </p>
        </>}
      </> : <div className="catalog-empty">
        <h2 className="text-base font-medium">{catalog.loadingDetail ? 'Открываем запись…' : 'Выберите запись слева'}</h2>
        <p className="mt-2 text-sm text-stone-500">Прослушайте аудио, внесите расшифровку и отметьте проверенный эталон.</p>
        {catalog.error && <p role="status" className="mt-3 text-sm text-red-700">{catalog.error}</p>}
      </div>}
    </section>
    {trashTarget && <TrashDialog target={trashTarget} busy={confirming} error={confirmError ? catalog.error || confirmError : ''}
      onCancel={() => setTrashTarget(null)} onConfirm={() => void confirmTrash()} />}
  </div>;
}
