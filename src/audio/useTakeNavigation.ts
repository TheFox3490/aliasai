import { useEffect, useRef, useState } from 'react';
import type { RecorderState } from './useRecorder';

export type WorkspaceView = 'record' | 'catalog' | 'evaluation' | 'dialogue' | 'synthesis' | 'models';
export type TakeIntent = { kind: 'view'; view: WorkspaceView } | { kind: 'close' | 'reload' | 'discard' };

export function useTakeNavigation(options: {
  recorder: RecorderState; save: () => Promise<boolean>; discard: () => void;
  flush: () => Promise<void>; changeView: (view: WorkspaceView) => void;
}) {
  const current = useRef(options); current.current = options;
  const [intent, setIntent] = useState<TakeIntent | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const deciding = useRef(false), resolving = useRef(false), bypassUnload = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const { recorder } = current.current;
      if (bypassUnload.current || !recorder.needsDecision()) return;
      event.preventDefault(); event.returnValue = '';
      if (deciding.current) return;
      deciding.current = true; recorder.audio.current?.pause();
      recorder.release('blur');
      void window.aliasAI.takeUnloadAction().then(kind => {
        if (mounted.current) { setError(''); setIntent({ kind }); }
      }).catch(() => {
        deciding.current = false;
        recorder.setNotice('Не удалось завершить переход. Дубль остался в окне; сохраните его или повторите закрытие.');
      });
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => { mounted.current = false; window.removeEventListener('beforeunload', beforeUnload); };
  }, []);

  async function perform(action: TakeIntent) {
    await current.current.flush();
    current.current.recorder.audio.current?.pause();
    if (action.kind === 'view') current.current.changeView(action.view);
    else if (action.kind === 'close' || action.kind === 'reload') {
      bypassUnload.current = true;
      if (action.kind === 'close') window.close(); else window.location.reload();
    }
  }
  function open(action: TakeIntent) {
    if (deciding.current) return;
    deciding.current = true; current.current.recorder.audio.current?.pause();
    setError(''); setIntent(action);
  }
  function stay() {
    if (resolving.current) return;
    deciding.current = false; setIntent(null); setError('');
  }
  async function resolve(save: boolean) {
    if (!intent || resolving.current || ['opening','recording','stopping','saving'].includes(current.current.recorder.phase)) return;
    resolving.current = true; setBusy(true); setError('');
    try {
      if (save) {
        if (!current.current.recorder.take?.saved && !await current.current.save()) {
          setError('Не удалось сохранить дубль. Он остался в окне; повторите сохранение или продолжите проверку.'); return;
        }
      } else current.current.discard();
      await perform(intent);
      deciding.current = false; setIntent(null);
    } catch {
      setError('Не удалось завершить переход. Проверьте сохранение разметки и повторите действие.');
    } finally { resolving.current = false; setBusy(false); }
  }
  return { intent, busy, error, stay, saveAndProceed: () => void resolve(true), discardAndProceed: () => void resolve(false),
    requestView: (view: WorkspaceView) => {
      if (current.current.recorder.needsDecision()) open({ kind: 'view', view });
      else { setBusy(true); void perform({ kind: 'view', view }).catch(() => undefined).finally(() => setBusy(false)); }
    },
    requestDiscard: () => open({ kind: 'discard' }),
  };
}
