import { useCallback, useEffect, useRef, useState } from 'react';
import { MicrophoneCapture } from './capture';
import type { CaptureOptions, RecordingMetadata, SavedRecording, StopReason, SaveRecordingRequest } from '../../shared/recording';

export type Phase = 'off' | 'opening' | 'ready' | 'recording' | 'stopping' | 'saving';
export interface Preferences extends CaptureOptions { limitSeconds: 15 | 20 }
interface Take { wav: ArrayBuffer; metadata: RecordingMetadata; context?: SaveRecordingRequest['context']; saved?: SavedRecording }
const preferenceKey = 'aliasai.capture.v1';

function loadPreferences(): Preferences {
  const defaults: Preferences = { deviceId: 'default', noiseSuppression: false, echoCancellation: false, autoGainControl: false, limitSeconds: 20 };
  try {
    const stored = JSON.parse(localStorage.getItem(preferenceKey) ?? '{}');
    return {
      deviceId: typeof stored.deviceId === 'string' ? stored.deviceId : defaults.deviceId,
      noiseSuppression: stored.noiseSuppression === true,
      echoCancellation: stored.echoCancellation === true,
      autoGainControl: stored.autoGainControl === true,
      limitSeconds: stored.limitSeconds === 15 ? 15 : 20,
    };
  } catch { return defaults; }
}

function microphoneError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Нет доступа к микрофону. Проверьте разрешение для desktop-приложений в настройках Windows.';
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return 'Выбранный микрофон недоступен. Подключите его или выберите другой.';
    if (error.name === 'NotReadableError') return 'Микрофон занят или недоступен. Проверьте подключение и другие приложения.';
  }
  return error instanceof Error ? error.message : 'Не удалось включить микрофон.';
}

export function useRecorder(enabled = true, context?: SaveRecordingRequest['context']) {
  const contextSnapshot = useRef(context);
  const [preferences, setPreferences] = useState(loadPreferences);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [phase, setPhase] = useState<Phase>('off');
  const [notice, setNotice] = useState('Выберите микрофон и включите его для проверки уровня.');
  const [meter, setMeter] = useState({ rms: 0, peak: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [take, setTake] = useState<Take | null>(null);
  const [active, setActive] = useState<{ label: string; settings: MediaTrackSettings; sampleRate: number } | null>(null);
  const capture = useRef<MicrophoneCapture | null>(null);
  const currentPhase = useRef<Phase>('off');
  const metadata = useRef<RecordingMetadata | null>(null);
  const closeAfterStop = useRef(false);
  const owner = useRef<string | null>(null);
  const started = useRef(0);
  const generation = useRef(0);
  const audio = useRef<HTMLAudioElement>(null);
  const changePhase = useCallback((value: Phase) => { currentPhase.current = value; setPhase(value); }, []);

  useEffect(() => {
    try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)); } catch { /* Preferences are optional. */ }
  }, [preferences]);

  const refreshDevices = useCallback(async () => {
    try { setDevices((await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'audioinput')); }
    catch (error) { setNotice(microphoneError(error)); }
  }, []);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', refreshDevices);
      generation.current++;
      void capture.current?.close();
      capture.current = null;
    };
  }, [refreshDevices]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = window.setInterval(() => setElapsed(Math.min((performance.now() - started.current) / 1000, preferences.limitSeconds)), 100);
    return () => clearInterval(timer);
  }, [phase, preferences.limitSeconds]);

  const disconnectNow = useCallback(() => {
    closeAfterStop.current = false;
    const previous = capture.current;
    capture.current = null;
    void previous?.close();
    setActive(null);
    setMeter({ rms: 0, peak: 0 });
  }, []);

  const persist = useCallback(async (next: Take) => {
    changePhase('saving');
    setTake(next);
    try {
      const saved = await window.aliasAI.saveRecording({ wav: new Uint8Array(next.wav), metadata: next.metadata, context: next.context });
      setTake({ ...next, saved });
      setNotice(next.metadata.stopReason === 'max-duration' ? 'Достигнут лимит. WAV и параметры записи сохранены.'
        : next.metadata.stopReason === 'device-ended' ? 'Микрофон отключился. Полученная часть записи сохранена.'
        : next.metadata.stopReason === 'blur' ? 'Окно потеряло фокус. Запись остановлена и сохранена.'
        : 'WAV и параметры записи сохранены. Можно прослушать результат.');
    } catch { setNotice('Не удалось сохранить запись на диск. Аудио осталось в окне: повторите сохранение.'); }
    finally { changePhase(capture.current ? 'ready' : 'off'); }
  }, [changePhase]);

  async function connect() {
    if (currentPhase.current !== 'off') return;
    const attempt = ++generation.current;
    changePhase('opening');
    setNotice('Подключаем микрофон…');
    const { limitSeconds: _limit, ...requested } = preferences;
    try {
      const next = await MicrophoneCapture.open(requested, {
        onMeter: (rms, peak) => setMeter({ rms, peak }),
        onStopped: (wav, reason) => {
          owner.current = null;
          if (closeAfterStop.current) { disconnectNow(); closeAfterStop.current = false; }
          if (!wav || !metadata.current) {
            setNotice('Слишком короткое нажатие: аудио не получено. Попробуйте удерживать кнопку дольше.');
            changePhase(capture.current ? 'ready' : 'off');
            return;
          }
          void persist({ wav, metadata: { ...metadata.current, stopReason: reason }, context: contextSnapshot.current });
        },
        onEnded: () => {
          if (currentPhase.current === 'recording' || currentPhase.current === 'stopping') {
            closeAfterStop.current = true;
            capture.current?.stop('device-ended');
            changePhase('stopping');
          } else {
            disconnectNow();
            if (currentPhase.current !== 'saving') changePhase('off');
            setNotice('Микрофон отключился. Выберите устройство и включите его заново.');
          }
          void refreshDevices();
        },
        onError: (message) => {
          owner.current = null;
          disconnectNow();
          if (currentPhase.current !== 'saving') changePhase('off');
          setNotice(message);
        },
      });
      if (attempt !== generation.current) { await next.close(); return; }
      capture.current = next;
      setActive({ label: next.label, settings: next.settings, sampleRate: next.sampleRate });
      changePhase('ready');
      setNotice('Микрофон включён. Уровень отображается постоянно; в файл пишется только удержание PTT.');
      await refreshDevices();
    } catch (error) {
      if (attempt !== generation.current) return;
      changePhase('off');
      setNotice(microphoneError(error));
    }
  }

  const release = useCallback((reason: StopReason, expectedOwner?: string) => {
    if (expectedOwner && owner.current !== expectedOwner) return;
    owner.current = null;
    if (currentPhase.current === 'recording') { capture.current?.stop(reason); changePhase('stopping'); }
  }, [changePhase]);

  const begin = useCallback((inputOwner: string) => {
    const mic = capture.current;
    if (!enabled || currentPhase.current !== 'ready' || owner.current || !mic) return;
    if (take && !take.saved) { setNotice('Сначала сохраните предыдущую запись кнопкой «Повторить сохранение».'); return; }
    audio.current?.pause();
    contextSnapshot.current = context ? { ...context } : undefined;
    const { limitSeconds, ...requested } = preferences;
    metadata.current = {
      schemaVersion: 1, startedAt: new Date().toISOString(), stopReason: 'released', limitSeconds,
      microphoneLabel: mic.label, requested, trackSettings: mic.settings, audioContextSampleRate: mic.sampleRate,
    };
    if (!mic.start(limitSeconds)) { setNotice('Аудиосистема не готова. Отключите и снова включите микрофон.'); return; }
    owner.current = inputOwner;
    started.current = performance.now();
    setElapsed(0);
    changePhase('recording');
    setNotice('Идёт запись. Отпустите кнопку или пробел для завершения.');
  }, [preferences, changePhase, take, enabled, context]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (!enabled || event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, a, [contenteditable="true"], button:not([data-ptt])')) return;
      if (currentPhase.current !== 'ready') return;
      event.preventDefault();
      begin('keyboard');
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space' && owner.current === 'keyboard') { event.preventDefault(); release('released', 'keyboard'); }
    };
    const blur = () => release('blur');
    const visibility = () => { if (document.hidden) release('blur'); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [begin, release, enabled]);

  function disconnect() {
    if (currentPhase.current === 'recording') { closeAfterStop.current = true; release('disconnect'); }
    else if (currentPhase.current === 'ready') {
      disconnectNow();
      changePhase('off');
      setNotice('Микрофон выключен. Можно выбрать другое устройство или настройки.');
    }
  }

  return { preferences, setPreferences, devices, refreshDevices, phase, notice, setNotice, meter, elapsed, take, active,
    forgetTake: (id: string) => setTake(current => current?.saved?.id === id ? null : current),
    connect, disconnect, begin, release, audio, retrySave: () => { if (take && !take.saved) void persist(take); } };
}
