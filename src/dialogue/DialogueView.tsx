import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dialogue, DialogueConfig, DialogueStatus, DialogueSummary } from '../../shared/dialogue';
import { defaultDialogueConfig, dialogueContextTurns, dialoguePromptVersion } from '../../shared/dialogue';
import { asrModels } from '../../shared/asr';
import { useRecorder } from '../audio/useRecorder';
import type { Take } from '../audio/useRecorder';
import { errorText } from '../catalog/useCatalog';
import { PttKeySelect } from '../audio/PttKeySelect';

const phases = { idle: 'Готов к разговору', saving: 'Сохранение аудио…', preparing: 'Подготовка и распознавание…', generating: 'Gemma готовит ответ…', judging: 'Ожидание судьи…' };
const labels = { failed: 'Ошибка', cancelled: 'Остановлено', interrupted: 'Прервано при закрытии', blocked: 'Ход остановлен судьёй', pending: 'Обработка', completed: 'Готово' };
export function DialogueView() {
  const [dialogue, setDialogue] = useState<Dialogue | null>(null), [items, setItems] = useState<DialogueSummary[]>([]);
  const [config, setConfig] = useState<DialogueConfig>(defaultDialogueConfig);
  const [status, setStatus] = useState<DialogueStatus>({ busy: false, dialogueId: null, turnId: null, phase: 'idle' });
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const current = useRef<Dialogue | null>(null), mounted = useRef(true), submitting = useRef(false), changing = useRef(false);
  const list = useRef<HTMLDivElement>(null), player = useRef<HTMLAudioElement | null>(null), audioUrl = useRef('');
  const playbackAttempt = useRef(0), refreshAttempt = useRef(0);
  const setCurrent = useCallback((value: Dialogue) => { current.current = value; setDialogue(value); setConfig(value.config); }, []);
  const busy = pending || status.busy;

  const refresh = useCallback(async () => {
    const attempt = ++refreshAttempt.current;
    const id = current.current?.id;
    const [nextStatus, nextItems, next] = await Promise.all([window.aliasAI.getDialogueStatus(), window.aliasAI.listDialogues(), id ? window.aliasAI.getDialogue(id) : Promise.resolve(null)]);
    if (!mounted.current || attempt !== refreshAttempt.current) return;
    setStatus(nextStatus); setItems(nextItems);
    if (next && id === current.current?.id) setDialogue(next);
  }, []);

  async function send(take: Take) {
    const id = current.current?.id;
    if (!mounted.current || !id || submitting.current || changing.current) return;
    submitting.current = true; setPending(true); setError(''); stopPlayback();
    try { await window.aliasAI.sendDialogue({ dialogueId: id, wav: new Uint8Array(take.wav), metadata: take.metadata }); }
    catch (err) { if (mounted.current) setError(errorText(err)); }
    finally {
      submitting.current = false;
      if (mounted.current) { setPending(false); void refresh().catch(err => setError(errorText(err))); }
    }
  }
  const recorder = useRecorder(!!dialogue && !busy, { onCaptured: take => void send(take) });
  const captureBusy = ['opening', 'recording', 'stopping'].includes(recorder.phase);
  useEffect(() => { if (recorder.phase === 'recording') stopPlayback(); }, [recorder.phase]);

  useEffect(() => {
    mounted.current = true;
    void window.aliasAI.listDialogues().then(async saved => {
      if (!mounted.current) return;
      setItems(saved);
      if (saved[0]) { const restored = await window.aliasAI.getDialogue(saved[0].id); if (mounted.current && !current.current) setCurrent(restored); }
    }).catch(err => { if (mounted.current) setError(errorText(err)); });
    let running = false;
    const timer = setInterval(() => {
      if (running) return;
      running = true; void refresh().catch(err => { if (mounted.current) setError(errorText(err)); }).finally(() => { running = false; });
    }, 600);
    return () => { mounted.current = false; clearInterval(timer); stopPlayback(); void window.aliasAI.cancelDialogue(); };
  }, [refresh, setCurrent]);

  const last = dialogue?.turns.at(-1);
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [dialogue?.id, dialogue?.count, last?.status, last?.transcript]);

  function stopPlayback() { playbackAttempt.current++; player.current?.pause(); player.current = null; if (audioUrl.current) URL.revokeObjectURL(audioUrl.current); audioUrl.current = ''; }
  async function play(turnId: string) {
    if (!dialogue || captureBusy) return;
    stopPlayback(); const id = dialogue.id, attempt = playbackAttempt.current;
    try {
      const bytes = await window.aliasAI.readDialogueAudio(id, turnId);
      if (!mounted.current || attempt !== playbackAttempt.current || id !== current.current?.id) return;
      audioUrl.current = URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer], { type: 'audio/wav' }));
      player.current = new Audio(audioUrl.current); await player.current.play();
    } catch (err) { setError(errorText(err)); }
  }
  async function change(id?: string) {
    if (changing.current || captureBusy) return;
    changing.current = true; setPending(true); stopPlayback(); setError('');
    try {
      await window.aliasAI.cancelDialogue();
      const next = id ? await window.aliasAI.getDialogue(id) : await window.aliasAI.createDialogue(config);
      if (mounted.current) { setCurrent(next); setItems(await window.aliasAI.listDialogues()); }
    } catch (err) { if (mounted.current) setError(errorText(err)); }
    finally { changing.current = false; if (mounted.current) setPending(false); }
  }
  async function cancel() { try { await window.aliasAI.cancelDialogue(); await refresh(); } catch (err) { setError(errorText(err)); } }
  const micLocked = recorder.phase !== 'off';
  const ready = recorder.phase === 'ready' && !!dialogue && !busy;
  const previousPromptInContext = dialogue?.turns.filter(turn => turn.status === 'completed').slice(-dialogueContextTurns)
    .some(turn => turn.environment.promptVersion !== dialoguePromptVersion);

  return <section className="dialogue-workspace" aria-label="Голосовой диалог" data-dialogue-id={dialogue?.id ?? ''}>
    <aside className="dialogue-settings">
      <h2 className="text-sm font-semibold">Разговор с Gemma</h2>
      <label className="annotation-label">Сохранённый диалог
        <select className="desktop-select" aria-label="Сохранённый диалог" value={dialogue?.id ?? ''} disabled={captureBusy || pending} onChange={e => void change(e.target.value)}>
          {!dialogue && <option value="">Начните новый диалог</option>}
          {items.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString('ru-RU')} · {item.config.mode === 'audio' ? 'Аудио' : 'ASR'} · {item.count}</option>)}
        </select>
      </label>
      <fieldset disabled={captureBusy || busy} className="dialogue-config">
        <label className="annotation-label">Вход следующего диалога
          <select aria-label="Вход диалога" className="desktop-select" value={config.mode} onChange={e => setConfig({ ...config, mode: e.target.value as DialogueConfig['mode'] })}>
            <option value="audio">Аудио → Gemma</option><option value="asr">ASR → текст → Gemma</option>
          </select>
        </label>
        <label className="annotation-label">ASR {config.mode === 'audio' ? 'для судьи' : 'для собеседника и судьи'}
          <select aria-label="ASR диалога" className="desktop-select" value={config.asr} onChange={e => setConfig({ ...config, asr: e.target.value as DialogueConfig['asr'] })}>
            {(['gigaam-v3-ctc', 'whisper-small', 'qwen3-asr-0.6b'] as const).map(model => <option key={model} value={model}>{asrModels[model]}</option>)}
          </select>
        </label>
        <label className="annotation-label">Gemma · без мышления
          <select aria-label="Устройство Gemma" className="desktop-select" value={config.backend} onChange={e => setConfig({ ...config, backend: e.target.value as DialogueConfig['backend'] })}>
            <option value="vulkan">Vulkan · встроенная GPU</option><option value="cpu">CPU</option>
          </select>
        </label>
      </fieldset>
      <button className="desktop-button px-3" disabled={captureBusy || busy} onClick={() => void change()}>Новый диалог</button>
      <p className="text-xs text-stone-500">Настройки применяются к новому диалогу. Текущий: {dialogue ? `${dialogue.config.mode === 'audio' ? 'аудио' : 'ASR'} · ${dialogue.config.backend}` : 'не создан'}.</p>
      <div className="dialogue-microphone">
        <label className="annotation-label">Микрофон
          <select aria-label="Микрофон диалога" className="desktop-select" value={recorder.preferences.deviceId} disabled={micLocked} onChange={e => recorder.setPreferences({ ...recorder.preferences, deviceId: e.target.value })}>
            <option value="default">Устройство по умолчанию</option>
            {recorder.devices.filter(device => device.deviceId !== 'default').map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Микрофон ${index + 1}`}</option>)}
          </select>
        </label>
        <PttKeySelect recorder={recorder} />
        <details className="dialogue-processing"><summary>Обработка звука</summary><fieldset disabled={micLocked} className="grid gap-1 text-xs text-stone-600 mt-2">
          {([['noiseSuppression', 'Шумоподавление'], ['autoGainControl', 'Автогромкость'], ['echoCancellation', 'Эхоподавление']] as const).map(([key, label]) => <label key={key} className="flex items-center gap-2"><input type="checkbox" checked={recorder.preferences[key]} onChange={e => recorder.setPreferences({ ...recorder.preferences, [key]: e.target.checked })} />{label}</label>)}
        </fieldset></details>
        <button className="desktop-button px-3" disabled={captureBusy || !dialogue} onClick={() => recorder.phase === 'off' ? void recorder.connect() : recorder.disconnect()}>{recorder.phase === 'off' ? 'Включить микрофон' : 'Выключить микрофон'}</button>
      </div>
      <p className="text-xs text-stone-500">Озвучка отключена.<br />Судья пропускает без проверки.</p>
    </aside>
    <div className="dialogue-main">
      <div className="dialogue-heading"><h2 className="text-sm font-semibold">Свободный диалог</h2><span className="text-xs text-stone-500">{!dialogue ? 'Выберите режим и начните разговор' : dialogue.config.mode === 'audio' ? 'Gemma слышит исходное аудио' : 'Gemma читает результат ASR'}</span>
        {previousPromptInContext && <p className="w-full text-xs text-amber-800" role="status">Обновлён собеседник. Начните новый диалог, чтобы старые ответы не влияли на игру.</p>}
      </div>
      <div className="dialogue-messages" ref={list} tabIndex={0} aria-label="История диалога">
        {!dialogue?.count && <div className="dialogue-empty"><p>Можно объяснять слова, задавать вопросы и уточнять ответы.</p><p className="mt-2 text-xs">{dialogue ? `Включите микрофон и удерживайте кнопку или ${recorder.pttKeyLabel}.` : 'Выберите режим слева и нажмите «Новый диалог».'}</p></div>}
        {dialogue?.turns.map(turn => <article className="dialogue-turn" key={turn.id} data-turn-status={turn.status}>
          <div className="dialogue-user">
            <div className="flex items-center gap-3 text-xs text-stone-500"><b>Вы · {turn.durationSeconds.toFixed(1)} с</b><button className="text-teal-800 hover:underline" disabled={captureBusy} onClick={() => void play(turn.id)}>Прослушать</button></div>
            {dialogue.config.mode === 'asr' ? <p className="dialogue-text">{turn.transcript || (turn.status === 'pending' ? 'Распознавание…' : 'Речь не распознана')}</p> : <><p className="dialogue-text">Аудиореплика</p>{turn.transcript && <details><summary>ASR для судьи · не передаётся Gemma</summary><p className="dialogue-text">{turn.transcript}</p></details>}</>}
            <p className="dialogue-turn-meta">{turn.judge?.reason || (turn.status === 'pending' ? 'Ожидание судьи' : 'Судейство не выполнено')} · {labels[turn.status]}</p>
          </div>
          {turn.status === 'completed' && <div className="dialogue-assistant"><b className="text-xs text-teal-800">Gemma</b><p className="dialogue-text">{turn.reply}</p><p className="dialogue-turn-meta">Озвучка отключена · {((turn.timing.totalMs ?? 0) / 1000).toFixed(1)} с целиком · генерация {((turn.timing.generationMs ?? 0) / 1000).toFixed(1)} с</p></div>}
          {turn.error && <p role="status" className="text-xs text-red-700">{turn.error}</p>}
        </article>)}
      </div>
      <div className="dialogue-controls">
        <div className="flex items-center gap-3"><meter aria-label="Уровень микрофона диалога" min={0} max={1} value={recorder.meter.rms} className="flex-1" /><span className="font-mono text-xs text-stone-500">{recorder.elapsed.toFixed(1)} / {recorder.preferences.limitSeconds} с</span><button className="desktop-button px-3" disabled={!busy} onClick={() => void cancel()}>Остановить ответ</button></div>
        <button data-ptt className={`ptt-button ${recorder.phase === 'recording' ? 'bg-red-700' : 'bg-teal-800'}`} disabled={!ready && recorder.phase !== 'recording'}
          onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); stopPlayback(); recorder.begin(`pointer:${e.pointerId}`); }}
          onPointerUp={e => recorder.release('released', `pointer:${e.pointerId}`)} onPointerCancel={() => recorder.release('blur')}
          onLostPointerCapture={e => recorder.release('released', `pointer:${e.pointerId}`)} onContextMenu={e => e.preventDefault()}>
          {recorder.phase === 'recording' ? 'Идёт запись · отпустите, чтобы отправить' : busy ? phases[status.phase] === phases.idle ? 'Обработка реплики…' : phases[status.phase] : 'Удерживайте, чтобы говорить'}<span className="ptt-key">{recorder.pttKeyLabel}</span>
        </button>
        <p className={`dialogue-notice ${error ? 'text-red-700' : 'text-stone-500'}`} role="status">{error || recorder.notice}</p>
        <p className="text-[10px] text-stone-400">В контексте последние {dialogueContextTurns} завершённых ходов. Вся история и WAV сохраняются локально. Прерванные ходы в контекст не входят.</p>
      </div>
    </div>
  </section>;
}
