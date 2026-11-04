import type { RecordingDetail } from '../../shared/catalog';
import type { AsrRunStatus } from '../../shared/asr';
import { profileRole } from '../../shared/model-profiles';
import type { ModelProfile } from '../../shared/model-profiles';
import { asrLabel } from '../../shared/asr';
import type { AsrModel } from '../../shared/asr';
import { useAsr } from './useAsr';

const labels: Record<AsrRunStatus, string> = { running: 'В работе', succeeded: 'Готово', failed: 'Ошибка', cancelled: 'Остановлен', timeout: 'Превышено время', interrupted: 'Прерван' };
const seconds = (ms: number | null) => ms === null ? '—' : `${(ms / 1000).toFixed(2)} с`;

export function AsrView({ profiles, detail, canUseDraft, onUseDraft }: { profiles: ModelProfile[]; detail: RecordingDetail; canUseDraft: boolean; onUseDraft: (text: string) => void }) {
  const asr = useAsr(detail.id);
  const run = asr.selected;

  const phase = asr.status.phase === 'starting' ? 'Подготовка модели…' : asr.status.phase === 'loading' ? 'Загрузка модели в память…' : 'Распознавание…';
  return <div className="asr-panel">
    <select aria-label="Модель ASR" value={asr.model} disabled={asr.busy} onChange={event => asr.setModel(event.target.value as AsrModel)} className="desktop-select w-full">
      {profiles.filter(profile => profileRole(profile) === 'asr').map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
    </select>
    <div className="asr-toolbar">
      <select aria-label="Потоки ASR" value={asr.threads} disabled={asr.busy} onChange={event => asr.setThreads(Number(event.target.value) as 4 | 8)} className="desktop-select w-28">
        <option value={4}>4 потока CPU</option><option value={8}>8 потоков CPU</option>
      </select>
      <button onClick={() => void asr.transcribe()} disabled={asr.busy} className="desktop-button px-3">Распознать</button>
      {asr.busy ? <button onClick={asr.cancel} className="desktop-button px-3">Остановить ASR</button>
        : <button disabled={!canUseDraft || run?.status !== 'succeeded' || !run.text} className="desktop-button ml-auto px-3"
          title="Взять ASR-текст за основу пустого эталона. Статус останется «Черновик»; заполненный эталон не перезаписывается."
          onClick={() => run && onUseDraft(run.text)}>В черновик</button>}
    </div>
    <div className="flex min-w-0 gap-2">
      <select aria-label="История ASR" value={asr.selectedId} onChange={event => asr.setSelectedId(event.target.value)} className="desktop-select min-w-0 flex-1">
        {!asr.runs.length && <option value="">Прогонов пока нет</option>}
        {asr.runs.map(item => <option key={item.id} value={item.id}>{new Date(item.startedAt).toLocaleTimeString('ru-RU')} · {asrLabel(item.config)} · {labels[item.status]} · {item.config.cpuThreads} потоков</option>)}
      </select>
      {asr.runs.length < asr.total && <button className="desktop-button px-2" onClick={asr.loadMore}>Ещё ({asr.runs.length}/{asr.total})</button>}
    </div>
    <div className="asr-metrics" title={run ? JSON.stringify({ config: run.config, environment: run.environment }, null, 2) : ''}>
      <p>{run ? asrLabel(run.config) : profiles.find(profile => profile.id === asr.model)?.name}</p>
      <p>{run ? `Обработка ${seconds(run.inferenceMs)} · Всего ${seconds(run.totalMs)} · RTF ${run.inferenceMs === null ? '—' : (run.inferenceMs / (detail.durationSeconds * 1000)).toFixed(2)} · ${run.environment?.coldModelReported === false ? 'Время сервиса' : run.coldModel === null ? labels[run.status] : run.coldModel ? 'Загрузка' : 'Прогрето'} ${run.coldModel ? seconds(run.modelLoadMs) : ''}` : 'Веса загружаются один раз. Настройки и версии сохраняются с каждым прогоном.'}</p>
    </div>
    <label className="reference-field annotation-label">ASR-черновик
      <textarea aria-label="ASR-черновик" readOnly value={run ? run.status === 'succeeded' ? run.text : run.error || 'Прогон ещё выполняется…' : ''}
        placeholder="Нажмите «Распознать». Результат появится здесь; ручной эталон останется отдельным." className={`reference-text ${run && ['failed','timeout','interrupted'].includes(run.status) ? 'text-red-700' : ''}`} />
    </label>
    <p role="status" className="annotation-message text-stone-500">{asr.busy ? `${phase} ${asr.status.recordingId && asr.status.recordingId !== detail.id ? 'Для другой записи.' : ''}` : asr.message || (run?.status === 'succeeded' && !run.text ? 'Модель вернула пустой текст. Прогон сохранён.' : 'Проверьте текст по аудио, прежде чем использовать его как эталон.')}</p>
  </div>;
}
