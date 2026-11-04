import { useState } from 'react';
import type { ModelProfile, ModelProfileInput, ReasoningEffort } from '../../shared/model-profiles';
import { deepseekProfileId, generationSettings, profileRole, reasoningEfforts } from '../../shared/model-profiles';
import { errorText } from '../catalog/useCatalog';

const blank: ModelProfileInput = { kind: 'http', name: '', model: '', endpoint: '', contextSize: 8192, audio: false, reasoning: 'none' };
const effortLabels: Record<ReasoningEffort, string> = { omit: 'Не передавать параметр', none: 'Выключить', low: 'Низкое', medium: 'Среднее', high: 'Высокое', max: 'Максимальное' };

export function ModelsView({ profiles, onSaved }: { profiles: ModelProfile[]; onSaved: () => void }) {
  const [form, setForm] = useState<ModelProfileInput>(blank);
  const role = profileRole(form as ModelProfile);
  const defaults = { model: form.model, contextSize: form.contextSize };
  const [busy, setBusy] = useState(false), [checking, setChecking] = useState(false);
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  function edit(profile: ModelProfile) {
    setForm({ ...profile, kind: 'http', endpoint: profile.endpoint ?? (profile.id === deepseekProfileId ? 'https://routerai.ru/api/v1' : ''), key: '' });
    setMessage(''); setError('');
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setMessage(''); setError('');
    try { await action(); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  function test(id: string) {
    return run(async () => {
      setChecking(true);
      try { setMessage(`Модель ответила: ${await window.aliasAI.testModelProfile(id)}`); } finally { setChecking(false); }
    });
  }
  return <section className="studio-panel" aria-label="Подключения моделей">
    <h2 className="text-base font-semibold">Подключения моделей</h2>
    {profiles.map(profile => <div key={profile.id} className="studio-profile">
      <div className="min-w-0"><strong className="text-sm">{profile.name}</strong><div className="truncate text-xs text-stone-500">{({ chat: 'LLM', asr: 'ASR', tts: 'TTS' })[profileRole(profile)]} · {profile.model} · {profile.endpoint ? new URL(profile.endpoint).host : profile.id === deepseekProfileId ? 'RouterAI' : 'Нужен адрес API'}</div></div>
      {profile.kind === 'http' && <button className="desktop-button px-3" disabled={busy} onClick={() => void test(profile.id)}>Проверить</button>}
      <button className="desktop-button px-3" disabled={busy} onClick={() => edit(profile)}>Изменить</button>
    </div>)}
    <h3 className="text-sm font-semibold">{form.id ? 'Редактировать профиль' : 'Добавить профиль'}</h3>
    <form onSubmit={e => { e.preventDefault(); void run(async () => {
      const saved = await window.aliasAI.saveModelProfile(form);
      edit(saved); onSaved(); setMessage('Профиль сохранён.');
    }); }}>
      <fieldset className="studio-options" disabled={busy}>
        <label className="annotation-label">Роль<select className="desktop-select" value={role} disabled={!!form.id} onChange={e => setForm({ ...form, role: e.target.value as ModelProfileInput['role'] })}>
          <option value="chat">Собеседник / нормализация</option><option value="asr">Распознавание речи</option><option value="tts">Синтез речи</option>
        </select></label>
        <label className="annotation-label">Название<input required maxLength={120} className="desktop-select" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label className="annotation-label">ID модели<input required maxLength={200} className="desktop-select" value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></label>
          <label className="annotation-label">Адрес API<input required className="desktop-select" placeholder="http://127.0.0.1:8080/v1" value={form.endpoint ?? ''} onChange={e => setForm({ ...form, endpoint: e.target.value })} /></label>
          <label className="annotation-label">Ключ API<input autoComplete="off" type="password" className="desktop-select" placeholder={form.id ? 'Пустое поле сохраняет ключ для того же адреса' : 'Необязательно для локального сервера'} value={form.key ?? ''} onChange={e => setForm({ ...form, key: e.target.value })} /></label>
        {role === 'chat' && <>
          <label className="annotation-label">Контекст, токены<input required type="number" min={512} max={4194304} className="desktop-select" value={form.contextSize} onChange={e => setForm({ ...form, contextSize: Number(e.target.value) })} /></label>
          <label className="annotation-label">Лимит ответа<input type="number" min={1} max={131072} className="desktop-select" placeholder={String(generationSettings(defaults).maxTokens)} value={form.maxTokens ?? ''} onChange={e => setForm({ ...form, maxTokens: e.target.value ? Number(e.target.value) : undefined })} /></label>
          <label className="annotation-label">Лимит нормализации<input type="number" min={1} max={131072} className="desktop-select" placeholder={String(generationSettings(defaults, true).maxTokens)} value={form.normalizationMaxTokens ?? ''} onChange={e => setForm({ ...form, normalizationMaxTokens: e.target.value ? Number(e.target.value) : undefined })} /></label>
          {([['reasoningEffort', 'Усилие ответа'], ['normalizationReasoningEffort', 'Усилие нормализации']] as const).map(([field, label]) =>
            <label key={field} className="annotation-label">{label}<select className="desktop-select" value={form[field] ?? ''} onChange={e => setForm({ ...form, [field]: (e.target.value || undefined) as ReasoningEffort | undefined })}>
              <option value="">По умолчанию · {effortLabels[generationSettings(defaults, field === 'normalizationReasoningEffort').effort]}</option>
              {reasoningEfforts.map(effort => <option key={effort} value={effort}
                disabled={effort === 'none' && field === 'reasoningEffort' && form.reasoning === 'preserve'}>{effortLabels[effort]}</option>)}
            </select></label>)}
          <label className="annotation-label">История мышления<select className="desktop-select" value={form.reasoning} onChange={e => setForm({ ...form, reasoning: e.target.value as ModelProfileInput['reasoning'] })}>
            <option value="none">Обычные текстовые ответы</option><option value="preserve">Сохранять reasoning_content</option>
          </select></label>
          <label className="flex items-center gap-2 text-xs text-stone-600"><input type="checkbox" checked={form.audio} onChange={e => setForm({ ...form, audio: e.target.checked })} />Принимает WAV напрямую · звук отправляется на этот сервер</label>
        </>}
        {role === 'tts' && <>
          <label className="annotation-label">Голос<input required className="desktop-select" value={form.voice ?? ''} onChange={e => setForm({ ...form, voice: e.target.value })} /></label>
          <label className="annotation-label">Формат аудио<select className="desktop-select" value={form.format ?? 'wav'} onChange={e => setForm({ ...form, format: e.target.value as ModelProfileInput['format'] })}>
            <option value="wav">WAV</option><option value="mp3">MP3</option><option value="pcm">PCM16 моно</option>
          </select></label>
          {form.format === 'pcm' && <label className="annotation-label">Частота PCM, Гц<input required type="number" min={8000} max={192000} className="desktop-select" value={form.pcmSampleRate ?? 24000} onChange={e => setForm({ ...form, pcmSampleRate: Number(e.target.value) })} /></label>}
        </>}
        {role === 'asr' && <label className="flex items-center gap-2 text-xs text-stone-600"><input type="checkbox" checked={form.audio} onChange={e => setForm({ ...form, audio: e.target.checked })} />Расшифровывать через аудиовход LLM</label>}
      </fieldset>
      <div className="flex gap-2 mt-3"><button className="desktop-button px-3" type="submit" disabled={busy}>Сохранить профиль</button>
        <button className="desktop-button px-3" type="button" disabled={busy} onClick={() => { setForm(blank); setError(''); setMessage(''); }}>Новый профиль</button></div>
    </form>
    {checking && <div className="flex items-center gap-2 text-xs"><span>Проверка подключения…</span><button className="desktop-button px-3" onClick={() => void window.aliasAI.cancelSynthesis()}>Остановить</button></div>}
    {message && <p role="status" className="text-sm text-teal-800">{message}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
