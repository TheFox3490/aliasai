import { useCallback, useEffect, useRef, useState } from 'react';
import type { Annotation, CatalogPage, CatalogQuery, RecordingDetail, RecordingSummary } from '../../shared/catalog';

const empty: Annotation = { word: '', conditions: '', referenceText: '', referenceStatus: 'draft' };
export function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function useCatalog() {
  const [items, setItems] = useState<RecordingSummary[]>([]);
  const itemsRef = useRef<RecordingSummary[]>([]);
  const [counts, setCounts] = useState({ total: 0, totalAll: 0, trashTotal: 0 });
  const [trash, setTrash] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [search, setSearchState] = useState('');
  const [filter, setFilterState] = useState<CatalogQuery['status']>('all');
  const query = useRef<CatalogQuery>({ query: '', status: 'all' });
  const [loading, setLoading] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<RecordingDetail | null>(null);
  const detailRef = useRef<RecordingDetail | null>(null);
  const [audioBytes, setAudioBytes] = useState<Uint8Array | null>(null);
  const [audioError, setAudioError] = useState('');
  const [form, setForm] = useState<Annotation>(empty);
  const formRef = useRef<Annotation>(empty);
  const dirty = useRef(false);
  const [isDirty, setIsDirty] = useState(false);
  const [editTick, setEditTick] = useState(0);
  const editVersion = useRef(0);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState(false);
  const [closing, setClosing] = useState(false);
  const saveJob = useRef<Promise<void> | null>(null);
  const listToken = useRef(0);
  const navigation = useRef(false);
  const mounted = useRef(true);
  const unloading = useRef(false);
  const autosaveTimer = useRef<number | undefined>(undefined);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; listToken.current++; }; }, []);

  const publishPage = useCallback((page: CatalogPage, append = false) => {
    itemsRef.current = append ? [...itemsRef.current, ...page.items] : page.items;
    setItems(itemsRef.current);
    setCounts({ total: page.total, totalAll: page.totalAll, trashTotal: page.trashTotal });
    setWarnings(page.warnings); setError('');
  }, []);

  const loadList = useCallback(async (append = false, requestedQuery = query.current, publish = true): Promise<CatalogPage> => {
    const token = ++listToken.current;
    setLoading(true);
    try {
      const page = await window.aliasAI.listRecordings({ ...requestedQuery, offset: append ? itemsRef.current.length : 0, limit: 100 });
      if (publish && token === listToken.current && mounted.current) publishPage(page, append);
      return page;
    } catch (err) {
      if (token === listToken.current) setError(`Не удалось загрузить каталог: ${errorText(err)}`);
      throw err;
    } finally { if (token === listToken.current) setLoading(false); }
  }, [publishPage]);

  const flush = useCallback(async () => {
    if (saveJob.current) await saveJob.current;
    if (!dirty.current || !detailRef.current) return;
    const job = (async () => {
      setSaving(true);
      setSaveError(false);
      try {
        while (dirty.current && detailRef.current) {
          const version = editVersion.current;
          const saved = await window.aliasAI.updateAnnotation({ ...formRef.current,
            id: detailRef.current.id, expectedRevision: detailRef.current.revision });
          detailRef.current = saved;
          setDetail(saved);
          if (version === editVersion.current) { dirty.current = false; setIsDirty(false); }
        }
        setSaveMessage('Разметка сохранена');
        void loadList().catch(() => undefined);
      } catch (err) {
        setSaveError(true);
        setSaveMessage(errorText(err));
        throw err;
      } finally { setSaving(false); }
    })();
    saveJob.current = job;
    try { await job; } finally { if (saveJob.current === job) saveJob.current = null; }
  }, [loadList]);

  const readSelection = useCallback(async (id: string) => {
      const next = await window.aliasAI.getRecording(id);
      let audio: Uint8Array | null = null;
      let audioFailure = '';
      try { audio = await window.aliasAI.readRecordingAudio(id); }
      catch (err) { audioFailure = `Не удалось открыть аудио: ${errorText(err)}`; }
      return { next, audio, audioFailure };
  }, []);

  const publishSelection = useCallback((selection: Awaited<ReturnType<typeof readSelection>> | null) => {
      if (!mounted.current) return;
      const next = selection?.next ?? null;
      detailRef.current = next;
      setDetail(next);
      formRef.current = next ? { word: next.word, conditions: next.conditions, referenceText: next.referenceText, referenceStatus: next.referenceStatus } : empty;
      setForm(formRef.current);
      dirty.current = false;
      setIsDirty(false);
      setSaveError(false);
      setSaveMessage('Изменения сохраняются автоматически');
      setAudioBytes(selection?.audio ?? null);
      setAudioError(selection?.audioFailure ?? '');
      setError('');
  }, []);

  const select = useCallback(async (id: string) => {
    if (navigation.current || detailRef.current?.id === id) return;
    navigation.current = true;
    setLoadingDetail(true);
    try {
      await flush();
      publishSelection(await readSelection(id));
    } catch (err) { setError(errorText(err)); }
    finally { navigation.current = false; setLoadingDetail(false); }
  }, [flush, readSelection, publishSelection]);

  const updateForm = useCallback((patch: Partial<Annotation>) => {
    formRef.current = { ...formRef.current, ...patch };
    setForm(formRef.current);
    editVersion.current++;
    dirty.current = true;
    setIsDirty(true);
    setEditTick(value => value + 1);
    setSaveError(false);
    setSaveMessage('Есть несохранённые изменения');
  }, []);

  useEffect(() => {
    if (!dirty.current) return;
    const timer = window.setTimeout(() => void flush().catch(() => undefined), 700);
    autosaveTimer.current = timer;
    return () => clearTimeout(timer);
  }, [editTick, flush]);

  const discard = useCallback(async () => {
    if (saveJob.current || navigation.current || !detailRef.current) return;
    clearTimeout(autosaveTimer.current);
    navigation.current = true;
    setLoadingDetail(true);
    try {
      const next = await window.aliasAI.getRecording(detailRef.current.id);
      detailRef.current = next;
      setDetail(next);
      formRef.current = { word: next.word, conditions: next.conditions, referenceText: next.referenceText, referenceStatus: next.referenceStatus };
      setForm(formRef.current);
      editVersion.current++;
      dirty.current = false;
      setIsDirty(false);
      setSaveError(false);
      setError('');
      setSaveMessage('Загружена сохранённая разметка');
      void loadList().catch(() => undefined);
    } catch (err) { setSaveMessage(errorText(err)); setSaveError(true); }
    finally { navigation.current = false; setLoadingDetail(false); }
  }, [loadList]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadList().then(page => {
        if (!detailRef.current && page.items[0]) void select(page.items[0].id);
      }).catch(() => undefined);
    }, 180);
    return () => clearTimeout(timer);
  }, [search, filter, loadList, select]);

  useEffect(() => {
    const beforeClose = (event: BeforeUnloadEvent) => {
      if (!dirty.current && !saveJob.current) return;
      event.preventDefault();
      event.returnValue = '';
      if (unloading.current) return;
      unloading.current = true;
      setClosing(true);
      const action = window.aliasAI.takeUnloadAction();
      void Promise.all([flush(), action]).then(([, next]) => {
        if (next === 'close') window.close();
        else window.location.reload();
      }).catch(() => { unloading.current = false; setClosing(false); });
    };
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.code === 'KeyS' && dirty.current) {
        event.preventDefault();
        void flush().catch(() => undefined);
      }
    };
    window.addEventListener('beforeunload', beforeClose);
    window.addEventListener('keydown', shortcut);
    return () => { window.removeEventListener('beforeunload', beforeClose); window.removeEventListener('keydown', shortcut); };
  }, [flush]);

  const onSaved = useCallback(async (id: string) => {
    query.current = { ...query.current, trash: false };
    setTrash(false);
    await loadList();
    await select(id);
  }, [loadList, select]);

  const changeTrash = async (value: boolean) => {
    if (navigation.current || (query.current.trash ?? false) === value) return;
    navigation.current = true; setLoadingDetail(true);
    try {
      await flush();
      const nextQuery = { ...query.current, trash: value };
      const page = await loadList(false, nextQuery, false);
      const selection = page.items[0] ? await readSelection(page.items[0].id) : null;
      query.current = nextQuery;
      setTrash(value); publishPage(page); publishSelection(selection);
    } catch (err) { setError(errorText(err)); }
    finally { navigation.current = false; setLoadingDetail(false); }
  };
  const moveToTrash = async (expectedId?: string) => {
    if (!detailRef.current || navigation.current) return null;
    if (expectedId !== undefined && detailRef.current.id !== expectedId) {
      setError('Выбранная запись изменилась. Повторите действие для нужной записи.'); return null;
    }
    navigation.current = true; setLoadingDetail(true);
    try {
      await flush();
      const id = detailRef.current.id;
      await window.aliasAI.trashRecording(id, !detailRef.current.deletedAt);
      const page = await loadList(false, query.current, false);
      const selection = page.items[0] ? await readSelection(page.items[0].id) : null;
      publishPage(page); publishSelection(selection);
      return id;
    } catch (err) { setError(errorText(err)); return null; }
    finally { navigation.current = false; setLoadingDetail(false); }
  };

  return {
    items, ...counts, warnings, search, filter, trash, changeTrash, moveToTrash, loading, loadingDetail, error, detail, audioBytes, audioError,
    form, updateForm, isDirty, saving, closing, saveMessage, saveError, flush, select, onSaved, discard,
    refresh: () => void loadList().catch(() => undefined),
    loadMore: () => void loadList(true).catch(() => undefined),
    setSearch: (value: string) => { query.current = { ...query.current, query: value }; setSearchState(value); },
    setFilter: (value: CatalogQuery['status']) => { query.current = { ...query.current, status: value }; setFilterState(value); },
  };
}

export type CatalogState = ReturnType<typeof useCatalog>;
