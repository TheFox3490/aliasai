import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dialogue, DialogueConfig, DialogueSpeech, DialogueStatus, DialogueSummary, DialogueTurn } from '../../shared/dialogue';
import { defaultDialogueConfig, defaultDialogueSpeech, defaultRouterAiSpeech, dialogueModelName, dialoguePromptVersion, dialogueTokenLimit } from '../../shared/dialogue';
import type { ModelProfile } from '../../shared/model-profiles';
import { gemmaProfile, grokStt1Id, grokStt2Id, isChatProfile, isRouterAiChatProfile, profileRole, routerQwenTtsId, sameChatConnection } from '../../shared/model-profiles';
import { reasoningDisplay } from '../../shared/reasoning';
import { synthesisModels } from '../../shared/tts';
import { NormalizationControls } from '../synthesis/NormalizationControls';

import { useRecorder } from '../audio/useRecorder';
import type { Take } from '../audio/useRecorder';
import { errorText } from '../catalog/useCatalog';
import { PttKeySelect } from '../audio/PttKeySelect';
import { VoiceMessage } from './VoiceMessage';

const phases = { idle: 'Готов к разговору', saving: 'Сохранение аудио…', preparing: 'Подготовка и распознавание…', generating: 'Модель готовит ответ…', judging: 'Ожидание судьи…', speaking: 'Подготовка озвучки…' };
const labels = { failed: 'Ошибка', cancelled: 'Остановлено', interrupted: 'Прервано при закрытии', blocked: 'Ход остановлен судьёй', pending: 'Обработка', completed: 'Готово' };
const normalizationModes = { none: 'Без нормализации', rules: 'Локальные правила', llm: 'Нейросеть' };

function ReplyNormalization({ turn }: { turn: DialogueTurn }) {
  const result = turn.normalization;
  const snapshot = turn.environment.config as DialogueConfig | undefined;
  const config = result?.config ?? snapshot?.speech?.normalization;
  const text = result?.text ?? turn.synthesis?.text;
  const thinking = reasoningDisplay(result);
  if (text === undefined && !(config && turn.tts === 'failed')) return null;
  const model = config?.method === 'llm' ? result?.model ?? config.profileId : undefined;
  return <details className="dialogue-transcript" data-normalization>
    <summary>Нормализация</summary>
    <p className="text-xs text-stone-600" data-normalization-mode>
      {config ? normalizationModes[config.method] : 'Режим не сохранён'}{model && ` · ${model}`}
    </p>
    <p className="dialogue-text" data-normalization-text>{text ?? 'Подготовленный текст недоступен.'}</p>
    {thinking && <details data-normalization-reasoning>
      <summary>Рассуждения нормализатора</summary><p className="dialogue-text">{thinking}</p>
    </details>}
  </details>;
}

export function DialogueView({ profiles }: { profiles: ModelProfile[] }) {
  const [dialogue, setDialogue] = useState<Dialogue | null>(null), [items, setItems] = useState<DialogueSummary[]>([]);
  const [config, setConfig] = useState<DialogueConfig>(defaultDialogueConfig);
  const [status, setStatus] = useState<DialogueStatus>({ busy: false, dialogueId: null, turnId: null, phase: 'idle' });
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const [autoReply, setAutoReply] = useState('');
  const current = useRef<Dialogue | null>(null), mounted = useRef(true), submitting = useRef(false), changing = useRef(false);
  const list = useRef<HTMLDivElement>(null), playback = useRef<{ id: string; stop: () => void } | null>(null);
  const refreshAttempt = useRef(0);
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

  async function submitTurn(action: (id: string) => Promise<void>) {
    const id = current.current?.id;
    if (!mounted.current || !id || submitting.current || changing.current) return;
    submitting.current = true; setPending(true); setError(''); stopPlayback();
    try {
      await action(id);
      const next = await window.aliasAI.getDialogue(id);
      if (mounted.current && current.current?.id === id) { setDialogue(next); setAutoReply(next.turns.at(-1)?.synthesis?.id ?? ''); }
    }
    catch (err) { if (mounted.current) setError(errorText(err)); }
    finally {
      submitting.current = false;
      if (mounted.current) { setPending(false); void refresh().catch(err => setError(errorText(err))); }
    }
  }
  function send(take: Take) {
    return submitTurn(id => window.aliasAI.sendDialogue({ dialogueId: id, wav: new Uint8Array(take.wav), metadata: take.metadata }));
  }
  const recorder = useRecorder(!!dialogue?.config.profile && !busy, { onCaptured: take => void send(take), onBeforeCapture: stopPlayback });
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

  function stopPlayback() { playback.current?.stop(); playback.current = null; }
  function newDialogueConfig(): DialogueConfig {
    if (!routerAi) return config;
    if (config.asr === grokStt1Id && config.speech?.model === routerQwenTtsId
        && dialogue?.config.asr === grokStt1Id && dialogue.config.speech?.model === routerQwenTtsId) {
      return { ...config, asr: grokStt2Id, speech: { ...defaultRouterAiSpeech, normalization: config.speech.normalization } };
    }
    return { ...config, speech: config.speech ?? defaultRouterAiSpeech };
  }
  async function change(id?: string, apply = false) {
    if (changing.current || captureBusy) return;
    changing.current = true; setPending(true); stopPlayback(); setError('');
    try {
      await window.aliasAI.cancelDialogue();
      const next = id ? (apply ? await window.aliasAI.updateDialogueConnection(id, config) : await window.aliasAI.getDialogue(id)) :
        await window.aliasAI.createDialogue(newDialogueConfig());
      if (mounted.current) { setCurrent(next); setItems(await window.aliasAI.listDialogues()); }
    } catch (err) { if (mounted.current) setError(errorText(err)); }
    finally { changing.current = false; if (mounted.current) setPending(false); }
  }
  async function cancel() { try { await window.aliasAI.cancelDialogue(); await refresh(); } catch (err) { setError(errorText(err)); } }
  async function changeSpeech(speech: DialogueSpeech) {
    if (changing.current || submitting.current || captureBusy) return;
    const id = current.current?.id;
    if (!id) { setConfig(value => ({ ...value, speech })); return; }
    changing.current = true; setPending(true); setError('');
    try {
      const next = await window.aliasAI.updateDialogueSpeech(id, speech);
      if (mounted.current && current.current?.id === id) {
        refreshAttempt.current++;
        current.current = next; setDialogue(next); setConfig(value => ({ ...value, speech }));
      }
    } catch (err) { if (mounted.current) setError(errorText(err)); }
    finally { changing.current = false; if (mounted.current) setPending(false); }
  }
  const micLocked = recorder.phase !== 'off';
  const ready = recorder.phase === 'ready' && !!dialogue?.config.profile && !busy;
  const previousPromptInContext = dialogue?.turns.filter(turn => turn.status === 'completed')
    .some(turn => turn.environment.promptVersion !== dialoguePromptVersion);
  const selectedProfile = profiles.find(profile => profile.id === (config.profileId ?? gemmaProfile.id)) ?? gemmaProfile;
  const savedConnection = dialogue?.config.profile;
  const canApply = dialogue && (!savedConnection || !sameChatConnection(savedConnection, selectedProfile)
    || dialogue.config.mode !== config.mode || dialogue.config.asr !== config.asr);
  const ttsProfiles = profiles.filter(profile => profileRole(profile) === 'tts');
  const routerAi = isRouterAiChatProfile(selectedProfile);
  const speech = config.speech ?? (!dialogue && routerAi ? defaultRouterAiSpeech : defaultDialogueSpeech);
  const modelName = dialogueModelName(dialogue?.config ?? config);

  return <section className="dialogue-workspace" aria-label="Голосовой диалог" data-dialogue-id={dialogue?.id ?? ''}>
    <aside className="dialogue-settings">
      <h2 className="text-sm font-semibold">Разговор с {modelName}</h2>
      <label className="annotation-label">Сохранённый диалог
        <select className="desktop-select" aria-label="Сохранённый диалог" value={dialogue?.id ?? ''} disabled={captureBusy || pending} onChange={e => void change(e.target.value)}>
          {!dialogue && <option value="">Начните новый диалог</option>}
          {items.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString('ru-RU')} · {dialogueModelName(item.config)} · {item.config.mode === 'audio' ? 'Аудио' : 'ASR'} · {item.count}</option>)}
        </select>
      </label>
      <fieldset disabled={captureBusy || busy} className="dialogue-config">
        <label className="annotation-label">Модель собеседника
          <select aria-label="Модель собеседника" className="desktop-select" value={selectedProfile.id} onChange={e => {
            const profile = profiles.find(item => item.id === e.target.value)!;
            const router = isRouterAiChatProfile(profile);
            const wasRouter = isRouterAiChatProfile(selectedProfile);
            let asr = config.asr;
            if (router && !wasRouter && (asr === defaultDialogueConfig.asr || asr === grokStt1Id)) asr = grokStt2Id;
            if (!router && wasRouter && asr === grokStt2Id) asr = defaultDialogueConfig.asr;
            setConfig({ ...config, asr, profileId: profile.id, profile, ...(!profile.audio ? { mode: 'asr' as const } : {}) });
          }}>
            {profiles.filter(isChatProfile).map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
          </select>
        </label>
        <label className="annotation-label">Вход диалога
          <select aria-label="Вход диалога" className="desktop-select" value={config.mode} onChange={e => setConfig({ ...config, mode: e.target.value as DialogueConfig['mode'] })}>
            <option value="audio" disabled={!selectedProfile.audio}>Аудио → модель</option><option value="asr">ASR → текст → модель</option>
          </select>
        </label>
        <label className="annotation-label">ASR {config.mode === 'audio' ? 'для судьи' : 'для собеседника и судьи'}
          <select aria-label="ASR диалога" className="desktop-select" value={config.asr} onChange={e => setConfig({ ...config, asr: e.target.value as DialogueConfig['asr'] })}>
            {profiles.filter(profile => profileRole(profile) === 'asr' && !profile.audio).map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
          </select>
        </label>

      </fieldset>
      <button className="desktop-button px-3" disabled={captureBusy || busy} onClick={() => void change()}>Новый диалог</button>
      {canApply && <>
        <button className="desktop-button px-3" disabled={captureBusy || busy || (config.mode === 'audio' && !selectedProfile.audio)}
          onClick={() => void change(dialogue.id, true)}>Применить к текущему диалогу</button>
        {config.mode === 'audio' && dialogue.count > 0 && <p className="text-xs text-stone-500">При продолжении выбранный сервер получит аудио завершённых реплик.</p>}
      </>}
      <p className="text-xs text-stone-500">{dialogue && !savedConnection ? 'Выберите подключение и примените его, чтобы продолжить.' : dialogue ? `Текущий: ${modelName} · ${dialogue.config.mode === 'audio' ? 'аудио' : 'ASR'}.` : 'Выберите подключение для нового диалога.'}</p>
      <fieldset disabled={captureBusy || busy} className="dialogue-config">
        <legend className="text-xs font-semibold text-stone-600">Озвучка реплики</legend>
        <label className="annotation-label">Модель озвучки<select className="desktop-select" aria-label="Модель озвучки" value={speech.model} onChange={e => {
          const model = e.target.value as DialogueSpeech['model'];
          void changeSpeech(model === 'off' ? { ...speech, model } : { model, voice: ttsProfiles.find(profile => profile.id === model)?.voice ?? 'reference', normalization: { ...speech.normalization, latin: model === 'silero' ? 'cyrillic' : 'preserve' } });
        }}><option value="off">Выключена</option>{ttsProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>
        {speech.model !== 'off' && <label className="annotation-label">Голос<select className="desktop-select" value={speech.voice} onChange={e => void changeSpeech({ ...speech, voice: e.target.value })}>
          {(speech.model === 'silero' ? [...new Set([speech.voice, ...synthesisModels.silero.voices])] : [speech.voice]).map(voice => <option key={voice}>{voice}</option>)}
        </select></label>}
        <NormalizationControls profiles={profiles} value={speech.normalization} onChange={normalization => void changeSpeech({ ...speech, normalization })} allowNone />
      </fieldset>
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
        <button className="desktop-button px-3" disabled={captureBusy || (!savedConnection && recorder.phase === 'off')} onClick={() => recorder.phase === 'off' ? void recorder.connect() : recorder.disconnect()}>{recorder.phase === 'off' ? 'Включить микрофон' : 'Выключить микрофон'}</button>
      </div>
      <p className="text-xs text-stone-500">Судья пропускает без проверки.</p>
    </aside>
    <div className="dialogue-main">
      <div className="dialogue-heading"><h2 className="text-sm font-semibold">Свободный диалог</h2><span className="text-xs text-stone-500">{!dialogue ? 'Выберите режим и начните разговор' : !savedConnection ? 'Требуется подключение' : dialogue.config.mode === 'audio' ? `${modelName} получает исходное аудио` : `${modelName} читает результат ASR`}</span>
        {previousPromptInContext && <p className="w-full text-xs text-amber-800" role="status">Обновлён собеседник. Начните новый диалог, чтобы старые ответы не влияли на игру.</p>}
      </div>
      <div className="dialogue-messages" ref={list} tabIndex={0} aria-label="История диалога">
        {!dialogue?.count && <div className="dialogue-empty"><p>Можно объяснять слова, задавать вопросы и уточнять ответы.</p><p className="mt-2 text-xs">{dialogue ? `Включите микрофон и удерживайте кнопку или ${recorder.pttKeyLabel}.` : 'Выберите режим слева и нажмите «Новый диалог».'}</p></div>}
        {dialogue?.turns.map(turn => {
          const snapshot = turn.environment.config as DialogueConfig | undefined;
          const speaker = snapshot ? dialogueModelName(snapshot) : modelName;
          const thinking = reasoningDisplay(turn);
          return <article className="dialogue-turn" key={turn.id} data-turn-status={turn.status}>
          <div className="dialogue-user">
            <b className="text-xs text-stone-500">Вы</b>
            <VoiceMessage id={`${dialogue.id}:${turn.id}:user`} label="Голосовое сообщение пользователя" duration={turn.durationSeconds}
              loadAudio={() => window.aliasAI.readDialogueAudio(dialogue.id, turn.id)} blocked={captureBusy} playback={playback} />
            {turn.transcript && <details className="dialogue-transcript"><summary>{(snapshot?.mode ?? dialogue.config.mode) === 'audio' ? 'ASR для судьи' : 'Распознанный текст ASR'}</summary><p className="dialogue-text">{turn.transcript}</p></details>}
            <p className="dialogue-turn-meta">{turn.judge?.reason || (turn.status === 'pending' ? 'Ожидание судьи' : 'Судейство не выполнено')} · {labels[turn.status]}</p>
          </div>
          {turn.status === 'completed' && <div className="dialogue-assistant"><b className="text-xs text-teal-800">{speaker}</b>
            <VoiceMessage id={`${dialogue.id}:${turn.id}:assistant`} label={`Голосовой ответ ${speaker}`} duration={turn.synthesis?.durationSeconds ?? 0}
              blocked={captureBusy} playback={playback} mime={turn.synthesis?.mime} autoPlay={!busy && !!turn.synthesis && autoReply === turn.synthesis.id}
              loadAudio={turn.synthesis ? () => window.aliasAI.readSynthesisAudio(turn.synthesis!.id) : undefined}
              unavailableText={turn.tts === 'failed' ? 'Озвучка не удалась' : turn.tts === null && status.phase === 'speaking' && status.turnId === turn.id ? 'Генерация голоса…' : 'Озвучка отключена'} />
            {turn.speechError && <details className="text-xs"><summary>Ошибка озвучки</summary>{turn.speechError}</details>}
            <details className="dialogue-transcript" data-reply-text><summary>Текст ответа</summary><p className="dialogue-text">{turn.reply}</p></details>
            <ReplyNormalization turn={turn} />
            {thinking && <details className="dialogue-transcript" data-reasoning-text><summary>Рассуждения модели</summary><p className="dialogue-text">{thinking}</p></details>}
            {turn.timing.totalMs !== undefined && <p className="dialogue-turn-meta">{(turn.timing.totalMs / 1000).toFixed(1)} с целиком{turn.timing.generationMs !== undefined && ` · генерация ${(turn.timing.generationMs / 1000).toFixed(1)} с`}</p>}</div>}
          {turn.tokens && <p className="text-[10px] text-stone-500">Контекст запроса: {turn.tokens.input.toLocaleString('ru-RU')} вход + {turn.tokens.output.toLocaleString('ru-RU')} ответ / {turn.tokens.limit.toLocaleString('ru-RU')} токенов.</p>}
          {turn.error && <div role={turn.status === 'failed' ? 'alert' : 'status'} className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" data-dialogue-error={turn.failure?.kind}>
            {turn.failure && <b className="block mb-1">{({ context: 'Контекст переполнен', generation: 'Ошибка генерации', timeout: 'Ответ не получен вовремя', processing: 'Ошибка обработки реплики' })[turn.failure.kind]}</b>}
            <p>{turn.error}</p>
            {turn.failure?.details && turn.failure.details !== turn.error && <details className="mt-1"><summary>Подробности ошибки</summary><p className="whitespace-pre-wrap break-words mt-1">{turn.failure.details}</p></details>}
            {turn.id === last?.id && ['failed', 'interrupted', 'cancelled'].includes(turn.status) && <button className="desktop-button mt-2 block px-3"
              disabled={busy || captureBusy || !savedConnection} onClick={() => void submitTurn(id => window.aliasAI.retryDialogue(id, turn.id))}>Повторить записанную реплику</button>}
          </div>}
        </article>; })}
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
        <p className="text-[10px] text-stone-400">Вся завершённая история передаётся без обрезки. Лимит модели — {dialogueTokenLimit(dialogue?.config ?? config).toLocaleString('ru-RU')} токенов.</p>
      </div>
    </div>
  </section>;
}
