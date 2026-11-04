import { useState } from 'react';
import type { ModelProfile, ModelProfileInput } from '../../shared/model-profiles';
import { deepseekProfileId } from '../../shared/model-profiles';
import { errorText } from '../catalog/useCatalog';

const blank: ModelProfileInput = { kind: 'http', name: '', model: '', endpoint: '', contextSize: 8192, audio: false, reasoning: 'none' };

export function ModelsView({ profiles, onSaved }: { profiles: ModelProfile[]; onSaved: () => void }) {
  const [form, setForm] = useState<ModelProfileInput>(blank);
  const [busy, setBusy] = useState(false), [checking, setChecking] = useState(false);
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  function edit(profile: ModelProfile) {
    if (profile.kind === 'gemma') return;
    setForm({ ...profile, kind: profile.kind, endpoint: profile.endpoint ?? (profile.id === deepseekProfileId ? 'https://routerai.ru/api/v1' : ''), key: '' });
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
      <div className="min-w-0"><strong className="text-sm">{profile.name}</strong><div className="truncate text-xs text-stone-500">{profile.model} · {profile.audio ? 'аудио и текст' : 'текст'} · {profile.contextSize.toLocaleString('ru-RU')} токенов</div></div>
      <button className="desktop-button px-3" disabled={busy} onClick={() => void test(profile.id)}>Проверить</button>
      {profile.kind !== 'gemma' && <button className="desktop-button px-3" disabled={busy} onClick={() => edit(profile)}>Изменить</button>}
    </div>)}
    <h3 className="text-sm font-semibold">{form.id ? 'Редактировать профиль' : 'Добавить профиль'}</h3>
    <form onSubmit={e => { e.preventDefault(); void run(async () => {
      const saved = await window.aliasAI.saveModelProfile(form);
      edit(saved); onSaved(); setMessage('Профиль сохранён.');
    }); }}>
      <fieldset className="studio-options" disabled={busy}>
        <label className="annotation-label">Тип подключения<select className="desktop-select" value={form.kind} disabled={!!form.id} onChange={e => setForm({ ...form, kind: e.target.value as ModelProfileInput['kind'] })}>
          <option value="http">Сервер по адресу · локальный или облачный</option><option value="managed">GGUF · запуск из AliasAI</option>
        </select></label>
        <label className="annotation-label">Название<input required maxLength={120} className="desktop-select" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label className="annotation-label">ID модели<input required maxLength={200} className="desktop-select" value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></label>
        <label className="annotation-label">Контекст, токены<input required type="number" min={512} max={4194304} className="desktop-select" value={form.contextSize} onChange={e => setForm({ ...form, contextSize: Number(e.target.value) })} /></label>
        {form.kind === 'http' ? <>
          <label className="annotation-label">Адрес API<input required className="desktop-select" placeholder="http://127.0.0.1:8080/v1" value={form.endpoint ?? ''} onChange={e => setForm({ ...form, endpoint: e.target.value })} /></label>
          <label className="annotation-label">Ключ API<input autoComplete="off" type="password" className="desktop-select" placeholder={form.id ? 'Пустое поле сохраняет ключ для того же адреса' : 'Необязательно для локального сервера'} value={form.key ?? ''} onChange={e => setForm({ ...form, key: e.target.value })} /></label>
          <label className="annotation-label">История мышления<select className="desktop-select" value={form.reasoning} onChange={e => setForm({ ...form, reasoning: e.target.value as ModelProfileInput['reasoning'] })}>
            <option value="none">Обычные текстовые ответы</option><option value="preserve">Сохранять reasoning_content</option>
          </select></label>
        </> : <>
          <label className="annotation-label">Путь к GGUF<input required className="desktop-select" value={form.gguf ?? ''} onChange={e => setForm({ ...form, gguf: e.target.value })} /></label>
          <label className="annotation-label">Путь к проектору GGUF<input className="desktop-select" value={form.projector ?? ''} onChange={e => setForm({ ...form, projector: e.target.value })} /></label>
          <label className="annotation-label">Устройство<select className="desktop-select" value={form.backend ?? 'vulkan'} onChange={e => setForm({ ...form, backend: e.target.value as 'cpu' | 'vulkan' })}>
            <option value="vulkan">Vulkan</option><option value="cpu">CPU</option>
          </select></label>
        </>}
        <label className="flex items-center gap-2 text-xs text-stone-600"><input type="checkbox" checked={form.audio} onChange={e => setForm({ ...form, audio: e.target.checked })} />Принимает WAV напрямую{form.kind === 'http' ? ' · звук отправляется на этот сервер' : ''}</label>
      </fieldset>
      <div className="flex gap-2 mt-3"><button className="desktop-button px-3" type="submit" disabled={busy}>Сохранить профиль</button>
        <button className="desktop-button px-3" type="button" disabled={busy} onClick={() => { setForm(blank); setError(''); setMessage(''); }}>Новый профиль</button></div>
    </form>
    {checking && <div className="flex items-center gap-2 text-xs"><span>Проверка подключения…</span><button className="desktop-button px-3" onClick={() => void window.aliasAI.cancelSynthesis()}>Остановить</button></div>}
    {message && <p role="status" className="text-sm text-teal-800">{message}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </section>;
}
