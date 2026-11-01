import { useCallback, useEffect, useState } from 'react';

export type PttKey = 'ControlRight' | 'F8';
export const pttKeyLabels: Record<PttKey, string> = { ControlRight: 'Правый Ctrl', F8: 'F8' };
const storageKey = 'aliasai.ptt.v1', changeEvent = 'aliasai:ptt-change';
const validKey = (value: unknown): value is PttKey => value === 'ControlRight' || value === 'F8';
function loadKey(): PttKey {
  try { const value = localStorage.getItem(storageKey); return validKey(value) ? value : 'ControlRight'; }
  catch { return 'ControlRight'; }
}
// Shared setting for both mounted recorder hooks; independent of microphone preferences.
export function usePttKey() {
  const [key, setKey] = useState<PttKey>(loadKey);
  useEffect(() => {
    const changed = (event: Event) => { const value = (event as CustomEvent).detail; if (validKey(value)) setKey(value); };
    const storage = () => setKey(loadKey());
    window.addEventListener(changeEvent, changed); window.addEventListener('storage', storage);
    return () => { window.removeEventListener(changeEvent, changed); window.removeEventListener('storage', storage); };
  }, []);
  const change = useCallback((value: PttKey) => {
    if (!validKey(value)) return;
    try { localStorage.setItem(storageKey, value); } catch { /* Still works for the current window. */ }
    window.dispatchEvent(new CustomEvent(changeEvent, { detail: value }));
  }, []);
  return { pttKey: key, setPttKey: change, pttKeyLabel: pttKeyLabels[key] };
}
