import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

export type VoicePlayback = RefObject<{ id: string; stop: () => void } | null>;
function clock(value: number) {
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The same player accepts a captured WAV or, later, synthesized reply audio. */
export function VoiceMessage({ id, label, duration, loadAudio, blocked, playback, mime = 'audio/wav', autoPlay = false, unavailableText = 'Аудио недоступно' }: {
  id: string; label: string; duration: number; loadAudio?: () => Promise<Uint8Array>;
  blocked: boolean; playback: VoicePlayback; mime?: string; autoPlay?: boolean; unavailableText?: string;
}) {
  const audio = useRef<HTMLAudioElement>(null), url = useRef(''), attempt = useRef(0), mounted = useRef(true), wantsPlay = useRef(false);
  const blockedRef = useRef(blocked); blockedRef.current = blocked;
  const loader = useRef(loadAudio); loader.current = loadAudio;
  const [src, setSrc] = useState(''), [loading, setLoading] = useState(false), [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false), [time, setTime] = useState(0), [error, setError] = useState('');
  const [actualDuration, setActualDuration] = useState(duration);
  useEffect(() => { if (!ready) setActualDuration(duration); }, [duration, ready]);
  const stop = useCallback(() => {
    attempt.current++; wantsPlay.current = false; audio.current?.pause();
    if (mounted.current) setLoading(false);
  }, []);
  const current = () => mounted.current && !blockedRef.current && playback.current?.id === id;
  const playLoaded = async () => {
    if (!current() || !audio.current) return;
    try { await audio.current.play(); }
    catch (err) { if (current() && err instanceof Error && err.name !== 'AbortError') setError('Не удалось воспроизвести. Попробуйте ещё раз.'); }
  };

  useEffect(() => {
    mounted.current = true;
    const node = audio.current;
    return () => {
      mounted.current = false; attempt.current++; wantsPlay.current = false;
      node?.pause();
      if (url.current) URL.revokeObjectURL(url.current);
      if (playback.current?.id === id) playback.current = null;
    };
  }, [id, playback]);
  useEffect(() => {
    if (blocked && playback.current?.id === id) { stop(); playback.current = null; }
  }, [blocked, id, playback, stop]);

  async function start(restart = false) {
    if (!loader.current || blockedRef.current || loading) return;
    const node = audio.current;
    if (!restart && node && !node.paused) { wantsPlay.current = false; node.pause(); return; }
    playback.current?.stop(); playback.current = { id, stop };
    wantsPlay.current = true; setError('');
    if (node && ready && node.readyState >= 1) {
      if (restart || node.ended) { node.currentTime = 0; setTime(0); }
      await playLoaded(); return;
    }
    const token = ++attempt.current; setLoading(true);
    try {
      const bytes = await loader.current();
      if (token !== attempt.current || !current()) return;
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer], { type: mime }));
      setReady(false); setSrc(url.current);
    } catch {
      if (token === attempt.current && current()) { wantsPlay.current = false; setLoading(false); setError('Не удалось открыть аудио. Нажмите воспроизведение, чтобы повторить.'); }
    }
  }
  const position = Math.min(time, actualDuration || 0), progress = actualDuration ? position / actualDuration * 100 : 0;
  const available = !!loadAudio, enabled = available && !blocked && !loading;
  const autoStarted = useRef('');
  useEffect(() => {
    if (!autoPlay || blocked || !available || autoStarted.current === id) return;
    const timer = setTimeout(() => { autoStarted.current = id; void start(true); }, 0);
    return () => clearTimeout(timer);
  }, [autoPlay, blocked, available, id]);
  return <div className="voice-message" data-voice-id={id} role="group" aria-label={label}>
    <audio ref={audio} src={src || undefined} hidden preload="metadata"
      onLoadedMetadata={() => {
        const node = audio.current;
        if (!node || node.currentSrc !== url.current) return;
        setReady(true); setLoading(false); setTime(0);
        if (Number.isFinite(node.duration)) setActualDuration(node.duration);
        if (wantsPlay.current && current()) void playLoaded();
      }}
      onPlay={() => { if (!current()) audio.current?.pause(); else { wantsPlay.current = false; setPlaying(true); } }}
      onPause={() => setPlaying(false)} onTimeUpdate={() => { if (audio.current) setTime(audio.current.currentTime); }}
      onEnded={() => { setPlaying(false); if (audio.current) setTime(audio.current.duration); }}
      onError={() => { if (url.current) { wantsPlay.current = false; setReady(false); setLoading(false); setPlaying(false); setError('Не удалось прочитать аудио. Нажмите воспроизведение, чтобы повторить.'); } }} />
    <div className={`voice-player ${available ? '' : 'voice-player-unavailable'}`} aria-busy={loading} title={!available ? unavailableText : undefined}>
      <button className="voice-play" disabled={!enabled} onClick={() => void start()}
        aria-label={playing ? 'Пауза' : 'Воспроизвести'} title={playing ? 'Пауза' : 'Воспроизвести'}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">{playing ? <path d="M7 5h4v14H7zm6 0h4v14h-4z" /> : <path d="M8 4v16l12-8z" />}</svg>
      </button>
      <div className="voice-track">
        <input type="range" className="voice-seek" aria-label="Позиция голосового сообщения" min={0} max={actualDuration || 1} step={0.01}
          value={position} disabled={!ready || blocked || loading} aria-valuetext={`${clock(position)} из ${clock(Math.ceil(actualDuration))}`}
          style={{ background: `linear-gradient(to right, #0f766e ${progress}%, #cbd5d1 ${progress}%)` }}
          onChange={event => { if (ready && !blocked && audio.current) { const next = Number(event.target.value); audio.current.currentTime = next; setTime(next); } }} />
        <div className="voice-time"><span>{!available ? unavailableText : loading ? 'Открываем аудио…' : 'Голосовое сообщение'}</span><span>{available ? `${clock(position)} / ${clock(Math.ceil(actualDuration))}` : '—'}</span></div>
      </div>
      <button className="voice-restart" aria-label="Воспроизвести с начала" title="Воспроизвести с начала" disabled={!enabled} onClick={() => void start(true)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 10a8 8 0 1 1 1.5 7M4 4v6h6" /></svg>
      </button>
    </div>
    {error && <p className="voice-error" role="status">{error}</p>}
  </div>;
}
