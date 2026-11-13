import { useState } from 'react';
import type { GenerationTarget, ModelProfileInput, ReasoningEffort, ThinkingFormat } from '../../shared/model-profiles';
import { generationFields, generationSettings, reasoningReplayFields, thinkingEfforts, thinkingFormats, usesThinkingTemplate } from '../../shared/model-profiles';

const formatLabels: Record<ThinkingFormat, string> = {
  effort: 'Плоский reasoning_effort', nested: 'Вложенный reasoning.effort · RouterAI',
  deepseek: 'Thinking и effort · прямой API DeepSeek', template: 'Шаблон llama.cpp · вкл. / выкл.',
  'qwen-template': 'Шаблон Qwen 3.8 · llama.cpp',
};

function ThinkingSwitch({ label, value, enabled, disabled, onChange }: {
  label: string; value?: boolean; enabled: string; disabled: string; onChange: (value?: boolean) => void;
}) {
  return <label className="annotation-label">{label}
    <select className="desktop-select" value={value === undefined ? '' : String(value)} onChange={e => {
      const value = e.target.value;
      onChange(value === '' ? undefined : value === 'true');
    }}>
      <option value="">Не задано</option><option value="true">{enabled}</option><option value="false">{disabled}</option>
    </select>
  </label>;
}

function GenerationSection({ target, profile, update, manual, setManual }: {
  target: GenerationTarget; profile: ModelProfileInput; update: (patch: Partial<ModelProfileInput>) => void;
  manual: boolean; setManual: (manual: boolean) => void;
}) {
  const fields = generationFields[target];
  const normalization = target === 'normalization';
  const format = profile.thinkingFormat;
  const deepseek = format === 'deepseek';
  const efforts = thinkingEfforts(format);
  const [setTemperature, setTemperatureMode] = useState(() => profile[fields.temperature] !== undefined);
  const defaultLimit = generationSettings({ contextSize: profile.contextSize }, normalization).maxTokens;

  return <fieldset className="model-generation-section">
    <legend className="px-1 text-xs font-semibold text-stone-700">{normalization ? 'Нормализация' : 'Ответ'}</legend>
    <label className="annotation-label">Лимит, токены
      <input type="number" min={1} max={131072} className="desktop-select" placeholder={String(defaultLimit)}
        value={profile[fields.maxTokens] ?? ''} onChange={e => update({ [fields.maxTokens]: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
    </label>
    <label className="annotation-label">Thinking
      <select className="desktop-select" value={manual ? 'manual' : 'server'} onChange={e => {
        const manual = e.target.value === 'manual';
        setManual(manual);
        if (!manual) update({ [fields.thinking]: undefined, [fields.effort]: undefined });
      }}><option value="server">Как на сервере</option><option value="manual">Вручную</option></select>
    </label>
    {manual && <>
      {(deepseek || usesThinkingTemplate(format)) && <ThinkingSwitch label={deepseek ? 'thinking.type' : 'enable_thinking'}
        value={profile[fields.thinking]} enabled={deepseek ? 'enabled' : 'true'} disabled={deepseek ? 'disabled' : 'false'}
        onChange={value => update({ [fields.thinking]: value })} />}
      {efforts.length > 0 && <label className="annotation-label">{format === 'nested' ? 'reasoning.effort' : 'reasoning_effort'}
        <select className="desktop-select" value={profile[fields.effort] ?? ''} onChange={e => update({ [fields.effort]: (e.target.value || undefined) as ReasoningEffort | undefined })}>
          <option value="">Не задано</option>{efforts.map(effort => <option key={effort}>{effort}</option>)}
        </select>
      </label>}
      {deepseek && <p className="text-xs text-stone-500">При выборе режима сервер отдаёт приоритет <code>thinking.type</code>.</p>}
    </>}
    <label className="annotation-label">Температура
      <select className="desktop-select" value={setTemperature ? 'manual' : 'server'} onChange={e => {
        const manual = e.target.value === 'manual';
        setTemperatureMode(manual);
        if (!manual) update({ [fields.temperature]: undefined });
      }}><option value="server">Как на сервере</option><option value="manual">Задать</option></select>
    </label>
    {setTemperature && <label className="annotation-label">temperature
      <input name={fields.temperature} type="number" min={0} step="any" required className="desktop-select" value={profile[fields.temperature] ?? ''}
        onChange={e => update({ [fields.temperature]: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
    </label>}
  </fieldset>;
}

export function ModelGenerationSettings({ profile, update }: {
  profile: ModelProfileInput; update: (patch: Partial<ModelProfileInput>) => void;
}) {
  const [manual, setManual] = useState(() => ({
    reply: profile.reasoningEffort !== undefined || profile.thinkingEnabled !== undefined,
    normalization: profile.normalizationReasoningEffort !== undefined || profile.normalizationThinkingEnabled !== undefined,
  }));
  function changeFormat(thinkingFormat: ThinkingFormat) {
    const patch: Partial<ModelProfileInput> = { thinkingFormat };
    for (const fields of Object.values(generationFields)) {
      const effort = profile[fields.effort];
      if (effort !== undefined && !thinkingEfforts(thinkingFormat).includes(effort)) patch[fields.effort] = undefined;
      if (usesThinkingTemplate(profile.thinkingFormat) !== usesThinkingTemplate(thinkingFormat) ||
          (thinkingFormat !== 'deepseek' && !usesThinkingTemplate(thinkingFormat))) patch[fields.thinking] = undefined;
    }
    update(patch);
  }

  return <div className="model-thinking-fields">
    <label className="annotation-label model-thinking-wide">Контекст, токены
      <input required type="number" min={512} max={4194304} className="desktop-select" value={profile.contextSize} onChange={e => update({ contextSize: Number(e.target.value) })} />
    </label>
    {(manual.reply || manual.normalization) && <label className="annotation-label model-thinking-wide">Формат управления thinking
      <select className="desktop-select" value={profile.thinkingFormat ?? 'effort'} onChange={e => changeFormat(e.target.value as ThinkingFormat)}>
        {thinkingFormats.map(format => <option key={format} value={format}>{formatLabels[format]}</option>)}
      </select>
    </label>}
    {(['reply', 'normalization'] as const).map(target => <GenerationSection key={target} target={target} profile={profile} update={update}
      manual={manual[target]} setManual={value => setManual(current => ({ ...current, [target]: value }))} />)}
    <fieldset className="model-generation-section model-thinking-wide">
      <legend className="px-1 font-mono text-xs text-stone-700">preserve_thinking</legend>
      <label className="annotation-label">Поле истории
        <select className="desktop-select" value={profile.reasoningReplay ?? ''} onChange={e => update({ reasoningReplay: (e.target.value || undefined) as ModelProfileInput['reasoningReplay'] })}>
          <option value="">Не задано</option>{reasoningReplayFields.map(field => <option key={field}>{field}</option>)}
        </select>
      </label>
      <ThinkingSwitch label="chat_template_kwargs.preserve_thinking" value={profile.preserveThinking} enabled="true" disabled="false"
        onChange={value => update({ preserveThinking: value })} />
      <p className="text-xs text-stone-500">Параметр шаблона llama.cpp для запросов с историей диалога.</p>
    </fieldset>
    <label className="model-thinking-wide flex items-center gap-2 text-xs text-stone-600"><input type="checkbox" checked={profile.audio}
      onChange={e => update({ audio: e.target.checked })} />Принимает WAV напрямую · звук отправляется на этот сервер</label>
  </div>;
}
