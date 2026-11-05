import { useState } from 'react';
import type { ModelProfileInput, ReasoningEffort, ReasoningReplayField, ThinkingFormat } from '../../shared/model-profiles';
import { reasoningReplayFields, thinkingEfforts, thinkingFormats } from '../../shared/model-profiles';
import { ModelRequestPreview } from './ModelRequestPreview';

const formatLabels: Record<ThinkingFormat, string> = {
  effort: 'Плоский reasoning_effort', nested: 'Вложенный reasoning.effort · RouterAI',
  deepseek: 'Thinking и effort · прямой API DeepSeek', template: 'Шаблон llama.cpp · вкл. / выкл.',
  'qwen-template': 'Шаблон Qwen 3.8 · llama.cpp',
};
type ThinkingSettings = Pick<ModelProfileInput, 'thinkingFormat' | 'reasoningEffort' | 'normalizationReasoningEffort'>;
export const effortFields = [['reasoningEffort', 'Усилие ответа'], ['normalizationReasoningEffort', 'Усилие нормализации']] as const;

export function ThinkingFormatOptions() {
  return thinkingFormats.map(format => <option key={format} value={format}>{formatLabels[format]}</option>);
}

export function withThinkingFormat(settings: ThinkingSettings, thinkingFormat: ThinkingFormat): ThinkingSettings {
  const available = thinkingEfforts(thinkingFormat);
  return { thinkingFormat,
    reasoningEffort: available.includes(settings.reasoningEffort ?? 'omit') ? settings.reasoningEffort : undefined,
    normalizationReasoningEffort: available.includes(settings.normalizationReasoningEffort ?? 'omit') ? settings.normalizationReasoningEffort : undefined };
}

export function ModelThinkingPrototype({ profile }: { profile: ModelProfileInput }) {
  const [settings, setSettings] = useState(() => withThinkingFormat(profile, profile.thinkingFormat ?? 'effort'));
  const [manual, setManual] = useState(() => effortFields.some(([field]) => (settings[field] ?? 'omit') !== 'omit'));
  const [replay, setReplay] = useState(!!profile.reasoningReplay);
  const [field, setField] = useState<ReasoningReplayField>(profile.reasoningReplay ?? 'reasoning_content');
  const [templatePreserve, setTemplatePreserve] = useState(profile.thinkingFormat === 'qwen-template' && !!profile.reasoningReplay);
  const preview = { ...profile, ...(manual ? settings : { reasoningEffort: undefined, normalizationReasoningEffort: undefined }),
    reasoningReplay: replay ? field : undefined };

  return <>
    <p className="mb-3 text-xs text-stone-600">Макет для сравнения. Настройки здесь не сохраняются, запросы не отправляются.</p>
    <div className="model-thinking-layout">
      <div className="grid content-start gap-3">
        <label className="annotation-label">Thinking<select className="desktop-select" value={manual ? 'manual' : 'server'} onChange={e => setManual(e.target.value === 'manual')}>
          <option value="server">Как на сервере</option><option value="manual">Вручную</option>
        </select></label>
        {manual && <>
          <label className="annotation-label">Формат управления thinking<select className="desktop-select" value={settings.thinkingFormat}
            onChange={e => setSettings(withThinkingFormat(settings, e.target.value as ThinkingFormat))}><ThinkingFormatOptions /></select></label>
          {effortFields.map(([key, label]) => <label key={key} className="annotation-label">{label}<select className="desktop-select" value={settings[key] ?? 'omit'}
            onChange={e => setSettings({ ...settings, [key]: e.target.value as ReasoningEffort })}>
            {thinkingEfforts(settings.thinkingFormat).map(effort => <option key={effort} value={effort}>{effort === 'omit' ? 'Как на сервере' : effort}</option>)}
          </select></label>)}
        </>}
        <fieldset className="model-prototype-preserve">
          <legend className="px-1 font-mono text-xs text-stone-700">preserve_thinking</legend>
          <label className="flex items-center gap-2 text-xs text-stone-700"><input type="checkbox" checked={replay} onChange={e => setReplay(e.target.checked)} />Передавать прошлые рассуждения</label>
          {replay && <>
            <label className="annotation-label">Поле истории<select className="desktop-select" value={field} onChange={e => setField(e.target.value as ReasoningReplayField)}>
              {reasoningReplayFields.map(name => <option key={name} value={name}>{name}</option>)}
            </select></label>
            <label className="flex items-start gap-2 text-xs text-stone-700"><input type="checkbox" checked={templatePreserve} onChange={e => setTemplatePreserve(e.target.checked)} />
              <span>Добавлять <code className="break-all">chat_template_kwargs.preserve_thinking: true</code></span>
            </label>
          </>}
        </fieldset>
      </div>
      <ModelRequestPreview profile={preview} prototypePreserve={replay && templatePreserve} />
    </div>
  </>;
}
