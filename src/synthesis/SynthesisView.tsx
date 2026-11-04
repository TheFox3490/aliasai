import { useEffect, useRef, useState } from 'react';
import { profileRole } from '../../shared/model-profiles';
import type { ModelProfile } from '../../shared/model-profiles';
import type { NormalizationConfig, NormalizedText, SynthesisModel, SynthesisRecord } from '../../shared/tts';
import { synthesisModels, synthesisLabel } from '../../shared/tts';
import { errorText } from '../catalog/useCatalog';
import { VoiceMessage } from '../dialogue/VoiceMessage';
import type { VoicePlayback } from '../dialogue/VoiceMessage';
import { NormalizationControls } from './NormalizationControls';

export function SynthesisView({ profiles, active }: { profiles: ModelProfile[]; active: boolean }) {
  const [original, setOriginal] = useState(''), [prepared, setPrepared] = useState('');
  const [model, setModel] = useState<SynthesisModel>('silero'), [voice, setVoice] = useState<string>('eugene');
  const ttsProfiles = profiles.filter(profile => profileRole(profile) === 'tts');
  const selectedProfile = ttsProfiles.find(profile => profile.id === model);
  const [method, setMethod] = useState<NormalizationConfig>({ method: 'rules', latin: 'cyrillic' });
  const [normalization, setNormalization] = useState<{ input: string; result: NormalizedText } | null>(null);
  const [rows, setRows] = useState<SynthesisRecord[]>([]), [more, setMore] = useState(false);
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [latest, setLatest] = useState('');
  const [startedAt, setStartedAt] = useState(0), [now, setNow] = useState(0);
  const rawRef = useRef<HTMLTextAreaElement>(null), preparedRef = useRef<HTMLTextAreaElement>(null);
  const playback: VoicePlayback = useRef(null);
  const inFlight = useRef(false), mounted = useRef(true);
  const visible = useRef(active); visible.current = active;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!active) { playback.current?.stop(); playback.current = null; return; }
    let current = true;
    void window.aliasAI.listSyntheses().then(items => {
      if (!current) return;
      const newest = new Set(items.map(item => item.id));
      setRows(rows => [...items, ...rows.filter(row => !newest.has(row.id))]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      setMore(items.length === 50);
    }).catch(error => { if (current) setError(errorText(error)); });
    return () => { current = false; };
  }, [active]);
  useEffect(() => {
    if (!busy || !active) return;
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 500);
    return () => clearInterval(timer);
  }, [busy, active]);

  async function run(label: string, action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(label); setError('');
    const start = Date.now(); setStartedAt(start); setNow(start);
    try { await action(); } catch (err) { if (mounted.current) setError(errorText(err)); }
    finally { inFlight.current = false; if (mounted.current) setBusy(''); }
  }
  async function normalize() {
    const result = await window.aliasAI.normalizeText(original, method);
    if (mounted.current) { setPrepared(result.text); setNormalization({ input: original, result }); }
  }
  async function speak(source: 'original' | 'prepared') {
    const field = source === 'original' ? rawRef.current : preparedRef.current;
    const all = source === 'original' ? original : prepared;
    const selection = field ? all.slice(field.selectionStart, field.selectionEnd) : '';
    const meta = source === 'prepared' ? normalization : null;
    const record = await window.aliasAI.synthesizeText({ source, text: selection.trim() ? selection : all,
      original: meta?.input ?? (original.trim() ? original : all), model, voice, normalization: meta?.result });
    if (mounted.current) { setRows(current => [record, ...current.filter(row => row.id !== record.id)]); setLatest(visible.current ? record.id : ''); }
  }
  async function loadMore() {
    const next = await window.aliasAI.listSyntheses(rows.length);
    if (mounted.current) { setRows(current => [...current, ...next]); setMore(next.length === 50); }
  }
  function restore(row: SynthesisRecord) {
    setOriginal(row.original); setPrepared(row.source === 'original' ? '' : row.text);
    if (ttsProfiles.some(profile => profile.id === row.model)) { setModel(row.model); setVoice(row.voice); }
    setNormalization(row.normalization ? { input: row.original, result: row.normalization } : null);
    if (row.normalization && row.normalization.config.method !== 'none') setMethod(row.normalization.config);
  }
  return <section className="studio-panel" aria-label="Синтез речи" hidden={!active} style={active ? undefined : { display: 'none' }}>
    <h2 className="text-base font-semibold">Синтез речи</h2>
    <fieldset className="studio-options" disabled={!!busy}>
      <label className="annotation-label">Движок
        <select className="desktop-select" aria-label="Движок синтеза" value={model} onChange={e => {
          const next = e.target.value as SynthesisModel;
          setModel(next); setVoice(ttsProfiles.find(profile => profile.id === next)?.voice ?? 'reference'); setMethod({ ...method, latin: next === 'silero' ? 'cyrillic' : 'preserve' });
        }}>{ttsProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select>
      </label>
      <label className="annotation-label">Голос
        <select className="desktop-select" aria-label="Голос синтеза" value={voice} onChange={e => setVoice(e.target.value)}>
          {(model === 'silero' ? [...new Set([voice, ...synthesisModels.silero.voices])] : [voice]).map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
      <NormalizationControls profiles={profiles} value={method} onChange={setMethod} />
    </fieldset>
    <div className="studio-editors">
      <div>
        <label className="annotation-label">Исходный текст<textarea ref={rawRef} aria-label="Исходный текст" value={original} onChange={e => setOriginal(e.target.value)} disabled={!!busy} maxLength={16000} /></label>
        <div className="flex flex-wrap gap-2"><button className="desktop-button px-3" disabled={!!busy || !original.trim()} onClick={() => void run('Нормализация…', normalize)}>Нормализовать</button>
          <button className="desktop-button px-3" disabled={!!busy || !original.trim()} onClick={() => void run(`Озвучка · ${selectedProfile?.name ?? model}`, () => speak('original'))}>Озвучить исходный</button></div>
      </div>
      <div>
        <label className="annotation-label">Подготовленный текст<textarea ref={preparedRef} aria-label="Подготовленный текст" value={prepared} onChange={e => setPrepared(e.target.value)} disabled={!!busy} maxLength={16000} /></label>
        <button className="desktop-button px-3" disabled={!!busy || !prepared.trim()} onClick={() => void run(`Озвучка · ${selectedProfile?.name ?? model}`, () => speak('prepared'))}>Озвучить подготовленный</button>
      </div>
    </div>
    <div className="flex gap-3 items-center text-xs text-stone-500"><span role="status">{busy || 'Чтобы озвучить часть текста, выделите её в поле.'}</span>
      {busy && <span aria-label="Время операции" className="font-mono">{Math.max(0, Math.floor((now - startedAt) / 1000))} с</span>}
      {busy && <button className="desktop-button px-3" onClick={() => void window.aliasAI.cancelSynthesis()}>Остановить</button>}</div>
    {normalization && <p className="text-xs text-stone-500">Подготовка {(normalization.result.elapsedMs / 1000).toFixed(2)} с{normalization.result.model ? ` · ${normalization.result.model}` : ''}{normalization.input !== original ? ' · исходный текст был изменён' : ''}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <h3 className="text-sm font-semibold">История синтеза</h3>
    {rows.length === 0 && <p className="text-xs text-stone-500">Готовые записи появятся здесь.</p>}
    {rows.map(row => <article className="studio-clip" key={row.id}>
      <div className="flex flex-wrap justify-between gap-2 text-xs"><strong>{row.profileName ?? synthesisLabel(row.model)} · {row.voice}</strong><span>{(row.timing.totalMs / 1000).toFixed(2)} с до аудио · {new Date(row.createdAt).toLocaleString('ru-RU')}</span></div>
      <p className="text-sm whitespace-pre-wrap break-words">{row.text}</p>
      <VoiceMessage id={row.id} label="Запись синтеза" duration={row.durationSeconds} mime={row.mime} playback={playback} blocked={!active} autoPlay={active && latest === row.id} loadAudio={() => window.aliasAI.readSynthesisAudio(row.id)} />
      <div className="flex flex-wrap justify-between gap-2 text-xs text-stone-500"><span>{row.source === 'dialogue' ? 'Диалог' : row.source === 'prepared' ? 'Подготовленный текст' : 'Исходный текст'}{row.normalization ? ` · ${row.normalization.model ?? ({ none: 'без нормализации', rules: 'локальные правила', llm: 'нейросеть' })[row.normalization.config.method]}` : ''}</span>
        <button className="desktop-button px-3" disabled={!!busy} onClick={() => restore(row)}>Вернуть в редактор</button></div>
    </article>)}
    {more && <button className="desktop-button px-3" disabled={!!busy} onClick={() => void run('Загрузка…', loadMore)}>Ещё записи</button>}
  </section>;
}
