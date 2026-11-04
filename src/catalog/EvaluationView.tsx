import { useEffect, useRef, useState } from 'react';
import type { RecordingSummary, RecordingSession } from '../../shared/catalog';
import type { EvaluationReport, MetricProfile } from '../../shared/evaluation';
import { errorRate, profileRules, summarize } from '../../shared/evaluation';
import { errorText } from './useCatalog';
import { profileRole } from '../../shared/model-profiles';
import type { ModelProfile } from '../../shared/model-profiles';
import { asrLabel } from '../../shared/asr';
import type { AsrModel } from '../../shared/asr';

type History = Awaited<ReturnType<typeof window.aliasAI.listEvaluations>>;
const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const seconds = (value: number | null) => value === null ? '—' : `${(value / 1000).toFixed(2)} с`;
const labels = { pending: 'Ожидает', running: 'Распознаётся', completed: 'Готово', failed: 'Ошибка', cancelled: 'Остановлено', interrupted: 'Прервано', skipped: 'Пропущено' };

export function EvaluationView({ profiles, sessions, onPlay }: { profiles: ModelProfile[]; sessions: RecordingSession[]; onPlay: (id: string) => void }) {
  const [candidates, setCandidates] = useState<RecordingSummary[]>([]), [total, setTotal] = useState(0);
  const [sessionId, setSessionId] = useState(''), [selected, setSelected] = useState<Set<string>>(new Set());
  const [threads, setThreads] = useState<4 | 8>(8), [profile, setProfile] = useState<MetricProfile>('ru-basic-v1'), [mode, setMode] = useState<'new' | 'latest'>('new');
  const [model, setModel] = useState<AsrModel>('whisper-small');
  const [report, setReport] = useState<EvaluationReport | null>(null), [history, setHistory] = useState<History>([]);
  const [activeId, setActiveId] = useState<string | null>(null), [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(''), [ordinal, setOrdinal] = useState(0), [loading, setLoading] = useState(false);
  const reportId = useRef<string | null>(null), generation = useRef(0);

  async function loadCandidates(append = false) {
    setLoading(true); const token = ++generation.current;
    try {
      const page = await window.aliasAI.listRecordings({ sessionId, limit: 200, offset: append ? candidates.length : 0 });
      if (token === generation.current) { setCandidates(current => append ? [...current, ...page.items] : page.items); setTotal(page.total); }
    } catch (err) { setError(errorText(err)); }
    finally { if (token === generation.current) setLoading(false); }
  }
  useEffect(() => { setSelected(new Set()); void loadCandidates(); return () => { generation.current++; }; }, [sessionId]);

  useEffect(() => {
    let disposed = false, pending = false;
    async function poll() {
      if (pending) return; pending = true;
      try {
        const [active, reports] = await Promise.all([window.aliasAI.getEvaluationStatus(), window.aliasAI.listEvaluations()]);
        if (disposed) return;
        setActiveId(active); setHistory(current => current.length > 50 ? [...reports, ...current.slice(50)] : reports);
        const id = reportId.current ?? active ?? reports[0]?.id;
        if (id) {
          const next = await window.aliasAI.getEvaluation(id);
          if (!disposed && (!reportId.current || reportId.current === id)) { const first = !reportId.current; reportId.current = id; setReport(next); if (first && next.items[0]) onPlay(next.items[0].source.id); }
        }
      } catch (err) { if (!disposed) setError(errorText(err)); }
      finally { pending = false; }
    }
    void poll(); const timer = window.setInterval(() => void poll(), 1000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);

  async function start() {
    setSubmitting(true); setError('');
    try {
      const next = await window.aliasAI.startEvaluation({ ids: [...selected], threads, profile, mode, model });
      reportId.current = next.id; setReport(next); setOrdinal(0); setActiveId(next.id);
      if (next.items[0]) onPlay(next.items[0].source.id);
    } catch (err) { setError(errorText(err)); }
    finally { setSubmitting(false); }
  }
  const summary = report ? summarize(report) : null, item = report?.items[ordinal];
  return <div className="workspace evaluation-workspace">
    <section className="catalog-sidebar" aria-label="Выбор записей для оценки">
      <div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Выбрано: {selected.size}</h2><button className="desktop-button px-2" disabled={loading} onClick={() => void loadCandidates()}>Обновить</button></div>
      <select className="desktop-select mt-2" aria-label="Сессия для оценки" value={sessionId} onChange={event => setSessionId(event.target.value)}>
        <option value="">Все сессии</option>{sessions.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
      </select>
      <div className="mt-2 flex gap-2"><button className="desktop-button flex-1 px-2" onClick={() => setSelected(new Set(candidates.slice(0, 500).map(candidate => candidate.id)))}>Выбрать загруженные</button><button className="desktop-button px-2" onClick={() => setSelected(new Set())}>Снять</button></div>
      <div className="catalog-list">
        {candidates.map(candidate => <label key={candidate.id} className="evaluation-candidate" title={`${new Date(candidate.startedAt).toLocaleString('ru-RU')} · ${candidate.conditions}`}>
          <input type="checkbox" aria-label={`Оценить ${candidate.word || candidate.id}`} checked={selected.has(candidate.id)} disabled={!selected.has(candidate.id) && selected.size >= 500}
            onChange={event => setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(candidate.id); else next.delete(candidate.id); return next; })} />
          <span className="min-w-0"><span className="block truncate text-xs font-medium">{candidate.word || 'Без слова'} · {candidate.durationSeconds.toFixed(1)} с</span><span className="block truncate text-[10px] text-stone-400">{new Date(candidate.startedAt).toLocaleString('ru-RU', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' })}</span><span className="text-[10px] text-stone-500">{candidate.referenceStatus === 'verified' ? 'Проверено' : candidate.referenceStatus === 'draft' ? 'Черновик — без метрик' : 'Исключено — без метрик'}</span></span>
        </label>)}
        {!candidates.length && <p className="p-3 text-xs text-stone-500">{loading ? 'Загрузка…' : 'Записей пока нет.'}</p>}
      </div>
      {candidates.length < total && <button className="desktop-button" disabled={loading} onClick={() => void loadCandidates(true)}>Загрузить ещё ({candidates.length}/{total})</button>}
    </section>
    <section className="evaluation-panel" aria-label="Пакетная оценка ASR">
      <div className="evaluation-options">
        <select className="desktop-select col-span-2" aria-label="Модель оценки" value={model} disabled={!!activeId || submitting} onChange={event => setModel(event.target.value as AsrModel)}>
          {profiles.filter(profile => profileRole(profile) === 'asr').map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
        <select className="desktop-select" aria-label="Профиль оценки" value={profile} disabled={!!activeId || submitting} onChange={event => setProfile(event.target.value as MetricProfile)}><option value="ru-basic-v1">Русский · базовый</option><option value="verbatim-v1">Строгий</option></select>
        <select className="desktop-select" aria-label="Потоки оценки" value={threads} disabled={!!activeId || submitting} onChange={event => setThreads(Number(event.target.value) as 4 | 8)}><option value={8}>8 потоков CPU</option><option value={4}>4 потока CPU</option></select>
        <select className="desktop-select" aria-label="Режим оценки" value={mode} disabled={!!activeId || submitting} onChange={event => setMode(event.target.value as 'new' | 'latest')}><option value="new">Новый прогон ASR</option><option value="latest">Последние попытки</option></select>
        {activeId ? <button className="desktop-button" disabled={submitting} onClick={() => void window.aliasAI.cancelEvaluation().catch(err => setError(errorText(err)))}>Остановить пакет</button> : <button className="desktop-button" disabled={!selected.size || submitting} onClick={() => void start()}>Начать ({selected.size})</button>}
      </div>
      <p className={`truncate text-[10px] ${error ? 'text-red-700' : 'text-stone-500'}`} role="status" title={error || profileRules[profile]}>{error || profileRules[profile]}</p>
      <div className="flex shrink-0 gap-2">
        <select className="desktop-select min-w-0 flex-1" aria-label="История оценок" value={report?.id ?? ''} onChange={event => {
          const id = event.target.value; reportId.current = id; setOrdinal(0);
          void window.aliasAI.getEvaluation(id).then(next => { if (reportId.current === id) { setReport(next); if (next.items[0]) onPlay(next.items[0].source.id); } }).catch(err => setError(errorText(err)));
        }}>
          {!report && <option value="">История пакетов</option>}
          {report && !history.some(entry => entry.id === report.id) && <option value={report.id}>Текущий пакет</option>}
          {history.map(entry => <option key={entry.id} value={entry.id}>{new Date(entry.createdAt).toLocaleString('ru-RU')} · {asrLabel(entry.config)} · {entry.count} · {labels[entry.status]} · {entry.profile}</option>)}
        </select>
        {history.length > 0 && history.length % 50 === 0 && <button className="desktop-button px-2" onClick={() => void window.aliasAI.listEvaluations(history.length).then(next => setHistory(current => [...current, ...next])).catch(err => setError(errorText(err)))}>Ещё</button>}
      </div>
      {summary && report ? <>
        <div className="evaluation-summary" title={`S=${summary.words.substitutions}, D=${summary.words.deletions}, I=${summary.words.insertions}, N=${summary.words.reference}. Статус: ${report.status}. ${report.rules}`}>
          <p><b>WER {percent(summary.wer)} · CER {percent(summary.cer)}</b> · оценено {summary.scored}/{summary.selected} · ошибок запуска {summary.failures}</p>
          <p>Холодные n={summary.cold.n}: медиана {seconds(summary.cold.median)}, p95 {seconds(summary.cold.p95)} · прогретые n={summary.warm.n}: {seconds(summary.warm.median)} / {seconds(summary.warm.p95)}</p>
          <p className="truncate" title={`${asrLabel(report.config)} · ${report.profile}`}>{asrLabel(report.config)} · {report.profile} · {report.mode === 'new' ? 'новые прогоны' : 'последние попытки'} · {labels[report.status]} · S/D/I/N: {summary.words.substitutions}/{summary.words.deletions}/{summary.words.insertions}/{summary.words.reference}</p>
        </div>
        <div className="evaluation-results" aria-label="Результаты пакета">
          {report.items.map(entry => <button key={entry.ordinal} className={`evaluation-row ${entry.ordinal === ordinal ? 'bg-teal-50' : ''}`} aria-pressed={entry.ordinal === ordinal} onClick={() => { setOrdinal(entry.ordinal); onPlay(entry.source.id); }}>
            <span className="truncate">{entry.ordinal + 1}. {entry.source.word || 'Без слова'}</span><span>{entry.score ? `WER ${percent(errorRate(entry.score.words))}` : labels[entry.status]}</span><span className="truncate text-stone-500" title={entry.reason}>{entry.reason || seconds(entry.totalMs)}</span>
          </button>)}
        </div>
        {item && <div className="evaluation-texts">
          <label className="annotation-label">Эталон · ревизия {item.source.revision}<textarea className="reference-text" aria-label="Эталон в отчёте" readOnly value={item.source.referenceText} /></label>
          <label className="annotation-label">Результат ASR<textarea className="reference-text" aria-label="Результат в отчёте" readOnly value={item.hypothesis} /></label>
        </div>}
      </> : <div className="catalog-empty"><p className="text-sm">Выберите записи и начните оценку.</p><p className="mt-2 text-xs text-stone-500">Для WER/CER сначала проверьте эталоны по аудио в каталоге. Последние попытки выбираются по совпадающим настройкам, включая ошибки.</p></div>}
    </section>
  </div>;
}
