import { useCallback, useEffect, useRef, useState } from 'react';
import type { AsrModel, AsrRun, AsrStatus } from '../../shared/asr';
import { errorText } from './useCatalog';

export function useAsr(recordingId: string | undefined) {
  const [runs, setRuns] = useState<AsrRun[]>([]);
  const [total, setTotal] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [threads, setThreads] = useState<4 | 8>(8);
  const [model, setModel] = useState<AsrModel>('whisper-small');
  const [status, setStatus] = useState<AsrStatus>({ busy: false, phase: 'idle', recordingId: null, runId: null });
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const currentId = useRef(recordingId);
  currentId.current = recordingId;
  const runsRef = useRef<AsrRun[]>([]);
  const requestToken = useRef(0);

  const refresh = useCallback(async (append = false, selectId?: string) => {
    const id = currentId.current;
    if (!id) return;
    const token = ++requestToken.current;
    try {
      const page = await window.aliasAI.listAsrRuns(id, append ? runsRef.current.length : 0);
      if (id !== currentId.current || token !== requestToken.current) return;
      const next = append ? [...runsRef.current, ...page.items] : page.items;
      runsRef.current = next; setRuns(next); setTotal(page.total);
      setSelectedId(previous => selectId ?? (next.some(run => run.id === previous) ? previous : next[0]?.id ?? ''));
    } catch (error) { if (id === currentId.current) setMessage(errorText(error)); }
  }, []);

  useEffect(() => {
    requestToken.current++;
    runsRef.current = []; setRuns([]); setTotal(0); setSelectedId(''); setMessage('');
    void refresh();
  }, [recordingId, refresh]);

  useEffect(() => {
    let live = true;
    let previousRun: string | null = null;
    const poll = async () => {
      try {
        const next = await window.aliasAI.getAsrStatus();
        if (!live) return;
        setStatus(next);
        if (next.runId !== previousRun) { previousRun = next.runId; void refresh(); }
      } catch (error) { if (live) setMessage(errorText(error)); }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 600);
    return () => { live = false; clearInterval(timer); };
  }, [refresh]);

  async function transcribe() {
    const id = currentId.current;
    if (!id || submitting || status.busy) return;
    setSubmitting(true); setMessage('');
    try {
      const run = await window.aliasAI.transcribeRecording(id, threads, model);
      if (id === currentId.current) {
        await refresh(false, run.id);
        setMessage(run.status === 'succeeded' ? 'ASR-черновик сохранён отдельно от эталона.' : run.error);
      }
    } catch (error) { if (id === currentId.current) setMessage(errorText(error)); }
    finally { setSubmitting(false); }
  }

  return { runs, total, selected: runs.find(run => run.id === selectedId) ?? null, selectedId, setSelectedId,
    threads, setThreads, model, setModel, status, busy: submitting || status.busy, message, transcribe,
    refresh: () => void refresh(), loadMore: () => void refresh(true),
    cancel: () => void window.aliasAI.cancelAsr().catch(error => setMessage(errorText(error))) };
}
