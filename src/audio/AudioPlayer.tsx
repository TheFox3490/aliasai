import { useState } from 'react';
import type { RefObject } from 'react';

function clock(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

export function AudioPlayer({ audio, src, duration, available, blocked, onPlay }: {
  audio: RefObject<HTMLAudioElement | null>; src: string; duration: number;
  available: boolean; blocked: boolean; onPlay: () => void;
}) {
  const [state, setState] = useState({ src: '', ready: false, playing: false, time: 0, error: '' });
  const [volume, setVolume] = useState(1), [muted, setMuted] = useState(false);
  const current = state.src === src ? state : { ready: false, playing: false, time: 0, error: '' };
  const ready = available && !!src && current.ready && !blocked;
  const time = Math.min(current.time, duration || 0), progress = duration ? time / duration * 100 : 0;
  const sync = () => {
    const node = audio.current;
    if (node && node.currentSrc === src) setState(previous => ({ ...previous, src, ready: node.readyState >= 1,
      playing: !node.paused, time: Number.isFinite(node.currentTime) ? node.currentTime : 0 }));
  };
  async function toggle() {
    const node = audio.current;
    if (!node || !ready) return;
    if (!node.paused) { node.pause(); return; }
    try { await node.play(); }
    catch (error) {
      if (node.getAttribute('src') === src && error instanceof Error && error.name !== 'AbortError') {
        setState(previous => ({ ...previous, error: 'Не удалось начать воспроизведение. Нажмите ещё раз.' }));
      }
    }
  }
  return <>
    <audio ref={audio} aria-label="Воспроизведение записи" src={src || undefined} hidden
      onLoadedMetadata={() => { setState({ src, ready: true, playing: false, time: 0, error: '' }); }}
      onTimeUpdate={sync} onPause={sync} onEnded={sync}
      onPlay={() => { if (!ready) audio.current?.pause(); else { onPlay(); sync(); } }}
      onVolumeChange={() => { if (audio.current) { setVolume(audio.current.volume); setMuted(audio.current.muted); } }}
      onError={() => { if (src) setState({ src, ready: false, playing: false, time: 0, error: 'Не удалось воспроизвести аудио.' }); }} />
    <div className="audio-player" role="group" aria-label="Плеер записи" aria-busy={available && !current.ready} style={{ visibility: available ? 'visible' : 'hidden' }}
      title={current.error || (blocked ? 'Открываем запись…' : undefined)}>
      <button className="player-button" aria-label={current.playing ? 'Пауза' : 'Воспроизвести'} disabled={!ready} onClick={() => void toggle()}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor">{current.playing ? <path d="M7 5h4v14H7zm6 0h4v14h-4z" /> : <path d="M8 4v16l12-8z" />}</svg>
      </button>
      <span className="player-time" aria-label="Время воспроизведения">{clock(time)} / {clock(duration)}</span>
      <input className="player-seek" type="range" aria-label="Позиция воспроизведения" min={0} max={duration || 1} step={0.01} value={time}
        disabled={!ready} aria-valuetext={`${clock(time)} из ${clock(duration)}`}
        style={{ background: `linear-gradient(to right, #0f766e ${progress}%, #d6d3d1 ${progress}%)` }}
        onChange={event => { if (ready && audio.current) { audio.current.currentTime = Number(event.target.value); sync(); } }} />
      <button className="player-button" aria-label={muted ? 'Включить звук' : 'Выключить звук'} disabled={!available}
        onClick={() => { if (audio.current) audio.current.muted = !audio.current.muted; }}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M11 4 5 9H2v6h3l6 5z" />{muted ? <path d="m16 8 6 8m0-8-6 8" /> : <><path d="M15 8a6 6 0 0 1 0 8" /><path d="M18 4a11 11 0 0 1 0 16" /></>}</svg>
      </button>
      <input className="player-volume" type="range" aria-label="Громкость воспроизведения" min={0} max={1} step={0.01} value={muted ? 0 : volume}
        disabled={!available} onChange={event => { if (audio.current) { audio.current.muted = false; audio.current.volume = Number(event.target.value); } }} />
      <span className="sr-only" role="status">{current.error}</span>
    </div>
  </>;
}
