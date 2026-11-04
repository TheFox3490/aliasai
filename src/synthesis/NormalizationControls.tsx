import type { ModelProfile } from '../../shared/model-profiles';
import { gemmaProfileId, profileRole } from '../../shared/model-profiles';
import type { NormalizationConfig } from '../../shared/tts';

export function NormalizationControls({ value, profiles, onChange, allowNone = false }: {
  value: NormalizationConfig; profiles: ModelProfile[]; onChange: (value: NormalizationConfig) => void; allowNone?: boolean;
}) {
  return <>
    <label className="annotation-label">Нормализация
      <select aria-label="Нормализация" className="desktop-select" value={value.method} onChange={e => onChange({ ...value,
        method: e.target.value as NormalizationConfig['method'], profileId: value.profileId ?? gemmaProfileId })}>
        {allowNone && <option value="none">Без нормализации</option>}
        <option value="rules">Автоматическая · локальные правила</option><option value="llm">Нейросетевая · через модель</option>
      </select>
    </label>
    {value.method === 'llm' && <label className="annotation-label">Модель нормализации
      <select className="desktop-select" aria-label="Модель нормализации" value={value.profileId ?? gemmaProfileId} onChange={e => onChange({ ...value, profileId: e.target.value })}>
        {profiles.filter(profile => profileRole(profile) === 'chat' && profile.kind === 'http').map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
      </select>
    </label>}
    {value.method !== 'none' && <label className="annotation-label">Латинские названия
      <select className="desktop-select" aria-label="Латинские названия" value={value.latin} onChange={e => onChange({ ...value, latin: e.target.value as NormalizationConfig['latin'] })}>
        <option value="cyrillic">Записать кириллицей</option><option value="preserve">Сохранить оригинал</option>
      </select>
    </label>}
  </>;
}
