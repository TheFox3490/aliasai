import { useCallback, useEffect, useRef, useState } from 'react';
import { MicrophoneCapture } from './capture';
import { captureAudioIssue } from '../../shared/wav';
import { usePttKey } from './usePttKey';
import type { CaptureOptions, RecordingMetadata, SavedRecording, StopReason, SaveRecordingRequest } from '../../shared/recording';

export type Phase = 'off' | 'opening' | 'ready' | 'recording' | 'stopping' | 'saving';
export interface Preferences extends CaptureOptions { limitSeconds: 15 | 20 }
export type TakeStep = 'prepare' | 'armed' | 'review' | 'saved';
type TakeContext = NonNullable<SaveRecordingRequest['context']>;
export interface Take { wav: ArrayBuffer; metadata: RecordingMetadata; context?: SaveRecordingRequest['context']; saved?: SavedRecording }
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

export function useRecorder(enabled = true, dialogue?: { onCaptured: (take: Take) => void; onBeforeCapture?: () => void }) {
  const ptt = usePttKey();
  const dialogueRef = useRef(dialogue); dialogueRef.current = dialogue;
  const contextSnapshot = useRef<TakeContext | null>(null);
  const [preparedContext, setPreparedContext] = useState<TakeContext | null>(null);
  const [step, setStepState] = useState<TakeStep>('prepare');
  const stepRef = useRef<TakeStep>('prepare');
  const setStep = useCallback((next: TakeStep) => { stepRef.current = next; setStepState(next); }, []);
  const [saveError, setSaveError] = useState(false);
  const [preferences, setPreferences] = useState(loadPreferences);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [phase, setPhase] = useState<Phase>('off');
  const [notice, setNotice] = useState('Выберите микрофон и включите его для проверки уровня.');
  const [meter, setMeter] = useState({ rms: 0, peak: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [take, setTakeState] = useState<Take | null>(null);
  const takeRef = useRef<Take | null>(null);
  const setTake = useCallback((next: Take | null) => { takeRef.current = next; setTakeState(next); }, []);
  const [active, setActive] = useState<{ label: string; settings: MediaTrackSettings; sampleRate: number } | null>(null);
  const capture = useRef<MicrophoneCapture | null>(null);
  const currentPhase = useRef<Phase>('off');
  const metadata = useRef<RecordingMetadata | null>(null);
  const closeAfterStop = useRef(false);
  const owner = useRef<string | null>(null);
  const reservedKey = useRef<string | null>(null);
  const discardCapture = useRef(false);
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

  const saveTake = useCallback(async () => {
    const next = takeRef.current;
    if (!next || next.saved || currentPhase.current === 'saving' || ['recording', 'stopping'].includes(currentPhase.current)) return null;
    changePhase('saving');
    setSaveError(false);
    try {
      const saved = await window.aliasAI.saveRecording({ wav: new Uint8Array(next.wav), metadata: next.metadata, context: next.context });
      setTake({ ...next, saved });
      setStep('saved');
      setNotice('Запись сохранена в каталоге. Выберите следующее слово или ещё один дубль этого слова.');
      return saved;
    } catch {
      setSaveError(true); setStep('review');
      setNotice('Не удалось сохранить запись на диск. Дубль остался в окне: повторите сохранение.');
      return null;
    }
    finally { changePhase(capture.current ? 'ready' : 'off'); }
  }, [changePhase, setStep, setTake]);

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
          if (discardCapture.current) {
            discardCapture.current = false;
            setStep(takeRef.current && !takeRef.current.saved ? 'review' : 'armed');
            changePhase(capture.current ? 'ready' : 'off');
            setNotice('Сочетание клавиш — запись отменена. Для разговора удерживайте только клавишу PTT.');
            return;
          }
          if (dialogueRef.current) {
            changePhase(capture.current ? 'ready' : 'off');
            if (!wav || !metadata.current) { setNotice('Слишком короткое нажатие: аудио не получено.'); return; }
            if (reason !== 'released' && reason !== 'max-duration') { setNotice('Запись прервана и не отправлена. Повторите реплику.'); return; }
            const issue = captureAudioIssue(new Uint8Array(wav));
            if (issue) { setNotice(issue); return; }
            setNotice('Реплика отправлена.');
            dialogueRef.current.onCaptured({ wav, metadata: { ...metadata.current, stopReason: reason } });
            return;
          }
          if (!wav || !metadata.current) {
            setStep(takeRef.current && !takeRef.current.saved ? 'review' : 'armed');
            setNotice('Слишком короткое нажатие: аудио не получено. Предыдущий дубль, если он был, остался на проверке.');
            changePhase(capture.current ? 'ready' : 'off');
            return;
          }
          const issue = captureAudioIssue(new Uint8Array(wav));
          if (issue) {
            const pending = takeRef.current && !takeRef.current.saved;
            setStep(pending ? 'review' : 'armed');
            changePhase(capture.current ? 'ready' : 'off');
            setNotice(issue + (pending ? ' Предыдущий дубль остался на проверке.' : ''));
            return;
          }
          setTake({ wav, metadata: { ...metadata.current, stopReason: reason }, context: contextSnapshot.current ?? undefined });
          setSaveError(false); setStep('review');
          changePhase(capture.current ? 'ready' : 'off');
          setNotice(reason === 'max-duration' ? 'Достигнут лимит. Прослушайте дубль и решите, сохранить ли его.'
            : reason === 'device-ended' ? 'Микрофон отключился. Полученная часть дубля доступна для проверки.'
            : reason === 'blur' ? 'Окно потеряло фокус. Дубль остановлен и ожидает вашего решения.'
            : 'Дубль готов. Прослушайте его, затем сохраните или перезапишите.');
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
      if (dialogueRef.current) setStep('armed');
      setNotice(dialogueRef.current ? 'Удерживайте кнопку или выбранную клавишу PTT. Отпускание отправит реплику.' : 'Микрофон включён. Подготовьте слово и нажмите «Готов к записи».');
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
    if (!enabled || document.querySelector('dialog[open]') || stepRef.current !== 'armed' || currentPhase.current !== 'ready' || owner.current || !mic) return;
    dialogueRef.current?.onBeforeCapture?.();
    audio.current?.pause();
    const { limitSeconds, ...requested } = preferences;
    metadata.current = {
      schemaVersion: 1, startedAt: new Date().toISOString(), stopReason: 'released', limitSeconds,
      microphoneLabel: mic.label, requested, trackSettings: mic.settings, audioContextSampleRate: mic.sampleRate,
    };
    if (!mic.start(limitSeconds)) { setNotice('Аудиосистема не готова. Отключите и снова включите микрофон.'); return; }
    discardCapture.current = false;
    owner.current = inputOwner;
    started.current = performance.now();
    setElapsed(0);
    changePhase('recording');
    setNotice('Идёт запись. Отпустите кнопку или клавишу PTT для завершения.');
  }, [preferences, changePhase, enabled]);

  useEffect(() => {
    // Electron synthetic input can expose code=ControlLeft with location=RIGHT.
    // Native events also identify the physical side through location.
    const physicalCode = (event: KeyboardEvent) => event.key === 'Control' && event.location === KeyboardEvent.DOM_KEY_LOCATION_RIGHT ? 'ControlRight' : event.code;
    const down = (event: KeyboardEvent) => {
      const code = physicalCode(event);
      if (owner.current === 'keyboard' && code !== reservedKey.current) {
        // Right Ctrl is also a modifier: Ctrl+C/etc must never send a voice turn.
        discardCapture.current = true; release('blur'); return;
      }
      if ((!enabled && !dialogueRef.current) || code !== ptt.pttKey || event.altKey || event.metaKey || event.shiftKey
          || (event.ctrlKey && ptt.pttKey !== 'ControlRight') || event.isComposing || document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target instanceof Element && target.closest('textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"])')) return;
      event.preventDefault();
      event.stopPropagation();
      reservedKey.current = code;
      if (event.repeat || !enabled || currentPhase.current !== 'ready' || stepRef.current !== 'armed') return;
      begin('keyboard');
    };
    const up = (event: KeyboardEvent) => {
      if (physicalCode(event) === reservedKey.current) {
        event.preventDefault(); event.stopPropagation(); reservedKey.current = null; release('released', 'keyboard');
      }
    };
    const blur = () => { reservedKey.current = null; release('blur'); };
    const visibility = () => { if (document.hidden) release('blur'); };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [begin, release, enabled, ptt.pttKey]);

  function disconnect() {
    if (currentPhase.current === 'recording') { closeAfterStop.current = true; release('disconnect'); }
    else if (currentPhase.current === 'ready') {
      disconnectNow();
      changePhase('off');
      setNotice('Микрофон выключен. Можно выбрать другое устройство или настройки.');
    }
  }

  function prepare(context: TakeContext, withoutWord: boolean) {
    if (!enabled || stepRef.current !== 'prepare' || currentPhase.current !== 'ready') return;
    if (!withoutWord && !context.word.trim()) { setNotice('Введите слово или выберите «Запись без слова».'); return; }
    const frozen = { word: withoutWord ? '' : context.word.trim(), sessionId: context.sessionId };
    contextSnapshot.current = frozen; setPreparedContext(frozen); setStep('armed');
    setNotice('Готово к записи. Удерживайте кнопку или клавишу PTT; после отпускания дубль останется на проверке.');
  }
  function reset() {
    if (['recording','stopping','saving','opening'].includes(currentPhase.current)) return;
    setTake(null); contextSnapshot.current = null; setPreparedContext(null); setSaveError(false); setStep('prepare');
    setNotice('Введите следующее слово или выберите «Запись без слова», затем подтвердите подготовку.');
  }
  function retake() {
    if (!contextSnapshot.current || ['recording','stopping','saving','opening'].includes(currentPhase.current)) return;
    if (takeRef.current?.saved) setTake(null);
    setSaveError(false); setStep('armed');
    setNotice('Повторный дубль того же слова. Удерживайте кнопку или клавишу PTT.');
  }
  const hasPendingTake = () => !!takeRef.current && !takeRef.current.saved;
  const needsDecision = () => hasPendingTake() || ['recording','stopping','saving'].includes(currentPhase.current);

  return { ...ptt, preferences, setPreferences, devices, refreshDevices, phase, notice, setNotice, meter, elapsed, take, active,
    step, preparedContext, prepare, reset, retake, saveTake, saveError, hasPendingTake, needsDecision,
    forgetTake: (id: string) => { if (takeRef.current?.saved?.id === id) reset(); },
    connect, disconnect, begin, release, audio };
}

export type RecorderState = ReturnType<typeof useRecorder>;
