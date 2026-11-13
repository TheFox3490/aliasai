import { useEffect, useRef, useState } from 'react';
import type { ModelProfile, ModelProfileInput, ProfileRole } from '../../shared/model-profiles';
import { deepseekProfileId, inNumberBounds, isChatProfile, profileRole, temperatureBounds, validSampling } from '../../shared/model-profiles';
import { errorText } from '../catalog/useCatalog';
import { ModelGenerationSettings } from './ModelGenerationSettings';

const blank: ModelProfileInput = { name: '', model: '', endpoint: '', contextSize: 8192, audio: false };
const roleLabels: Record<ProfileRole, string> = { chat: 'Собеседники и нормализация', asr: 'Распознавание речи', tts: 'Озвучка' };

export function ModelsView({ profiles, onSaved }: { profiles: ModelProfile[]; onSaved: () => void }) {
  const [editor, setEditor] = useState<ModelProfileInput | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [message, setMessage] = useState('');
  const activeCheck = useRef(false);
  function open(profile?: ModelProfile) {
    setMessage('');
    setEditor(profile ? {
      ...profile,
      temperature: inNumberBounds(profile.temperature, temperatureBounds) ? profile.temperature : undefined,
      normalizationTemperature: inNumberBounds(profile.normalizationTemperature, temperatureBounds) ? profile.normalizationTemperature : undefined,
      sampling: validSampling(profile.sampling),
      normalizationSampling: validSampling(profile.normalizationSampling),
      endpoint: profile.endpoint ?? (profile.id === deepseekProfileId ? 'https://routerai.ru/api/v1' : ''),
      key: '',
    } : blank);
  }
  async function test(id: string) {
    if (activeCheck.current) return;
    activeCheck.current = true;
    setChecking(id);
    try {
      const response = await window.aliasAI.testModelProfile(id);
      setChecks(current => ({ ...current, [id]: { ok: true, text: `Подключение работает · ${response}` } }));
    } catch (err) {
      setChecks(current => ({ ...current, [id]: { ok: false, text: errorText(err) } }));
    } finally {
      activeCheck.current = false;
      setChecking(null);
    }
  }
  return <section className="studio-panel models-panel" aria-label="Подключения моделей">
    <header className="models-header">
      <div><h2 className="text-base font-semibold">Подключения моделей</h2>
        <p className="text-xs text-stone-500">Профили для диалога, распознавания и озвучки.</p>
      </div>
      <button className="desktop-button model-profile-primary px-3" disabled={!!checking} onClick={() => open()}>Добавить профиль</button>
    </header>
    {message && <p role="status" className="text-sm text-teal-800">{message}</p>}
    <div className="models-list">
      {(Object.keys(roleLabels) as ProfileRole[]).map(role => {
        const group = profiles.filter(profile => profileRole(profile) === role);
        if (!group.length) return null;
        return <section className="models-group" key={role} aria-label={roleLabels[role]}>
          <h3 className="text-sm font-semibold text-stone-700">{roleLabels[role]}</h3>
          {group.map(profile => <div key={profile.id} className="studio-profile">
            <div className="min-w-0">
              <strong className="block truncate text-sm" title={profile.name}>{profile.name}</strong>
              <p className="truncate text-xs text-stone-500" title={profile.endpoint}>{profile.endpoint ? new URL(profile.endpoint).host : profile.id === deepseekProfileId ? 'RouterAI' : 'Нужен адрес API'}</p>
              <p className="truncate text-xs text-stone-500" title={profile.model}>{profile.model}</p>
              {checking === profile.id ? <p role="status" className="mt-1 text-xs text-stone-500">Проверка подключения…</p>
                : checks[profile.id] && <p role="status" className={`mt-1 break-words text-xs ${checks[profile.id].ok ? 'text-teal-800' : 'text-red-700'}`}>{checks[profile.id].text}</p>}
            </div>
            {checking === profile.id
              ? <button className="desktop-button px-3" onClick={() => void window.aliasAI.cancelSynthesis()}>Остановить</button>
              : (profile.endpoint || isChatProfile(profile)) && <button className="desktop-button px-3" disabled={!!checking} onClick={() => void test(profile.id)}>Проверить</button>}
            <button className="desktop-button px-3" disabled={!!checking} onClick={() => open(profile)}>Изменить</button>
          </div>)}
        </section>;
      })}
    </div>
    {editor && <ModelProfileDialog initial={editor} onClose={() => setEditor(null)} onSaved={saved => {
      setEditor(null);
      setMessage(`Профиль «${saved.name}» сохранён.`);
      setChecks(({ [saved.id]: _, ...rest }) => rest);
      onSaved();
    }} />}
  </section>;
}

function ModelProfileDialog({ initial, onClose, onSaved }: {
  initial: ModelProfileInput; onClose: () => void; onSaved: (profile: ModelProfile) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), nameInput = useRef<HTMLInputElement>(null), submitting = useRef(false);
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const role = form.role ?? 'chat';
  const title = initial.id ? 'Изменить профиль' : 'Добавить профиль';
  useEffect(() => { dialog.current?.showModal(); nameInput.current?.focus(); }, []);
  function close() {
    dialog.current?.close();
    onClose();
  }
  async function save() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError('');
    try {
      const profile = await window.aliasAI.saveModelProfile(form);
      dialog.current?.close();
      onSaved(profile);
    }
    catch (err) { setError(errorText(err)); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} className={`session-dialog model-profile-dialog${role === 'chat' ? ' model-profile-chat' : ''}`} aria-labelledby="model-profile-title"
    onCancel={event => { event.preventDefault(); if (!submitting.current) close(); }}>
    <div className="model-profile-form">
      <header className="models-header">
        <div><h2 id="model-profile-title" className="text-base font-semibold">{title}</h2>
          {initial.id && <p className="text-xs text-stone-500">{initial.name}</p>}
        </div>
        <button type="button" className="desktop-button px-3" aria-label="Закрыть редактор профиля" disabled={busy} onClick={close}>×</button>
      </header>
      <form className="model-profile-content" onSubmit={event => { event.preventDefault(); void save(); }}
        onInvalidCapture={event => {
          if (event.target instanceof HTMLElement) event.target.closest('details')?.setAttribute('open', '');
        }}
        onChange={() => setError('')}>
        <div className="model-profile-fields">
          <fieldset className="studio-options" disabled={busy}>
            <label className="annotation-label">Роль<select className="desktop-select" value={role} disabled={!!form.id} onChange={e => setForm({ ...form, role: e.target.value as ModelProfileInput['role'] })}>
              <option value="chat">Собеседник / нормализация</option><option value="asr">Распознавание речи</option><option value="tts">Синтез речи</option>
            </select></label>
            <label className="annotation-label">Название<input ref={nameInput} name="name" required maxLength={120} className="desktop-select" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            <label className="annotation-label">ID модели<input name="model" required maxLength={200} className="desktop-select" value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></label>
            <label className="annotation-label">Адрес API<input name="endpoint" required className="desktop-select" placeholder="http://127.0.0.1:8080/v1" value={form.endpoint ?? ''} onChange={e => setForm({ ...form, endpoint: e.target.value })} /></label>
            <label className="annotation-label">Ключ API<input name="key" autoComplete="off" type="password" className="desktop-select" placeholder={form.id ? 'Введите новый ключ при необходимости' : 'Необязательно для локального сервера'} value={form.key ?? ''} onChange={e => setForm({ ...form, key: e.target.value })} />
              {form.id && <span className="font-normal text-stone-500">Пустое поле сохранит ключ для прежнего адреса.</span>}
            </label>
            {role === 'chat' && <details className="model-profile-advanced">
              <summary className="cursor-pointer text-sm font-medium text-teal-800">Параметры генерации</summary>
              <ModelGenerationSettings profile={form} update={patch => { setError(''); setForm(current => ({ ...current, ...patch })); }} />
            </details>}
            {role === 'tts' && <>
              <label className="annotation-label">Голос<input required className="desktop-select" value={form.voice ?? ''} onChange={e => setForm({ ...form, voice: e.target.value })} /></label>
              <label className="annotation-label">Формат аудио<select className="desktop-select" value={form.format ?? 'wav'} onChange={e => setForm({ ...form, format: e.target.value as ModelProfileInput['format'] })}>
                <option value="wav">WAV</option><option value="mp3">MP3</option><option value="pcm">PCM16 моно</option>
              </select></label>
              {form.format === 'pcm' && <label className="annotation-label">Частота PCM, Гц<input required type="number" min={8000} max={192000} className="desktop-select" value={form.pcmSampleRate ?? 24000} onChange={e => setForm({ ...form, pcmSampleRate: Number(e.target.value) })} /></label>}
            </>}
            {role === 'asr' && <label className="flex items-center gap-2 text-xs text-stone-600"><input type="checkbox" checked={form.audio} onChange={e => setForm({ ...form, audio: e.target.checked })} />Расшифровывать через аудиовход LLM</label>}
          </fieldset>
        </div>
        {error && <p role="alert" className="break-words text-xs text-red-700">{error}</p>}
        <footer className="flex justify-end gap-2">
          <button className="desktop-button px-3" type="button" disabled={busy} onClick={close}>Отмена</button>
          <button className="desktop-button model-profile-primary px-3" type="submit" disabled={busy}>{busy ? 'Сохраняем…' : initial.id ? 'Сохранить изменения' : 'Создать профиль'}</button>
        </footer>
      </form>
    </div>
  </dialog>;
}
