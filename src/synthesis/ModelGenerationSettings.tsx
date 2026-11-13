import { useId, useState } from 'react';
import type { GenerationTarget, ModelProfileInput, NumberBounds, ReasoningEffort, ThinkingFormat } from '../../shared/model-profiles';
import { deepseekProfile, defaultGenerationLimit, gemmaProfile, generationFields, inNumberBounds, reasoningReplayFields, samplingKeys, samplingParameters, temperatureBounds, thinkingEfforts, thinkingFormats, tokenLimitBounds, usesThinkingTemplate } from '../../shared/model-profiles';
import { ModelRequestPreview } from './ModelRequestPreview';

const targets = ['reply', 'normalization'] as const;
const targetLabels: Record<GenerationTarget, string> = { reply: 'Ответ', normalization: 'Нормализация' };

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

function NumberSetting({ name, value, bounds, placeholder = 'Не задано', onChange }: {
  name: string; value?: number; bounds: NumberBounds; placeholder?: string; onChange: (value?: number) => void;
}) {
  const { min, max, integer } = bounds;
  const [fractionPrefix, setFractionPrefix] = useState<string>();
  return <input name={name} type="number" min={min} max={max} step={integer ? 1 : 'any'} className="desktop-select"
    placeholder={placeholder} value={fractionPrefix ?? value ?? ''} onChange={({ target }) => {
      if (target.validity.badInput) return;
      const number = target.valueAsNumber;
      if (!integer && min > 0 && min < 1 && number >= 0 && number < min) {
        // Let the user finish typing a decimal that starts with zero.
        setFractionPrefix(target.value);
        onChange(undefined);
        return;
      }
      setFractionPrefix(undefined);
      if (target.value === '') { onChange(undefined); return; }
      onChange(Math.min(max, Math.max(min, integer ? Math.trunc(number) : number)));
    }} onBlur={() => {
      if (fractionPrefix === undefined) return;
      setFractionPrefix(undefined);
      onChange(min);
    }} />;
}

const rangeNumber = new Intl.NumberFormat('ru-RU');

function SamplingRange({ bounds, hint }: { bounds: NumberBounds; hint?: string }) {
  return <span className="model-sampling-hint">
    {rangeNumber.format(bounds.min)} … {rangeNumber.format(bounds.max)}{bounds.integer ? ', целое' : ''}
    {hint && <> · {hint}</>}
  </span>;
}

function GenerationSection({ target, profile, update, changeFormat }: {
  target: GenerationTarget; profile: ModelProfileInput; update: (patch: Partial<ModelProfileInput>) => void;
  changeFormat: (format: ThinkingFormat) => void;
}) {
  const fields = generationFields[target];
  const normalization = target === 'normalization';
  const format = profile.thinkingFormat;
  const deepseek = format === 'deepseek';
  const efforts = thinkingEfforts(format);
  const [manual, setManual] = useState(() => profile[fields.thinking] !== undefined || profile[fields.effort] !== undefined);
  const defaultLimit = defaultGenerationLimit(profile.contextSize, normalization);
  const limit = profile[fields.maxTokens];
  const [limitMode, setLimitMode] = useState(() => limit === null ? 'server' : limit === undefined ? 'default' : 'manual');
  const sampling = profile[fields.sampling];

  function reset() {
    const preset = [gemmaProfile, deepseekProfile].find(preset => preset.id === profile.id);
    const presetLimit = preset?.[fields.maxTokens];
    setManual(false);
    setLimitMode(presetLimit === undefined ? 'default' : 'manual');
    update({ [fields.maxTokens]: presetLimit, [fields.effort]: undefined, [fields.thinking]: undefined,
      [fields.temperature]: undefined, [fields.sampling]: undefined,
      ...(normalization ? {} : { reasoningReplay: undefined, preserveThinking: undefined }) });
  }

  return <div className="model-thinking-fields">
    <button type="button" className="desktop-button model-thinking-wide justify-self-start px-4" onClick={reset}>Сбросить по умолчанию</button>
    <fieldset className="model-generation-section model-generation-controls model-thinking-wide">
      <legend className="sr-only">{targetLabels[target]}</legend>
      <label className="annotation-label">Лимит, токены
        <select className="desktop-select" value={limitMode} onChange={e => {
          const mode = e.target.value;
          setLimitMode(mode);
          update({ [fields.maxTokens]: mode === 'server' ? null : undefined });
        }}>
          <option value="default">AliasAI · {defaultLimit}</option>
          <option value="server">Как на сервере</option><option value="manual">Задать</option>
        </select>
      </label>
      {limitMode === 'manual' && <label className="annotation-label">max_tokens
        <NumberSetting name={fields.maxTokens} bounds={tokenLimitBounds} value={limit ?? undefined} placeholder={String(defaultLimit)}
          onChange={value => update({ [fields.maxTokens]: value })} />
      </label>}
      <label className="annotation-label">Thinking
        <select className="desktop-select" value={manual ? 'manual' : 'server'} onChange={e => {
          const manual = e.target.value === 'manual';
          setManual(manual);
          if (!manual) update({ [fields.thinking]: undefined, [fields.effort]: undefined });
        }}><option value="server">Как на сервере</option><option value="manual">Вручную</option></select>
      </label>
      {manual && <>
        <label className="annotation-label model-thinking-wide">Формат управления thinking
          <select className="desktop-select" value={format ?? 'effort'} onChange={e => changeFormat(e.target.value as ThinkingFormat)}>
            {thinkingFormats.map(format => <option key={format} value={format}>{formatLabels[format]}</option>)}
          </select>
          <span className="font-normal text-stone-500">Общий для обеих вкладок.</span>
        </label>
        {(deepseek || usesThinkingTemplate(format)) && <ThinkingSwitch label={deepseek ? 'thinking.type' : 'enable_thinking'}
          value={profile[fields.thinking]} enabled={deepseek ? 'enabled' : 'true'} disabled={deepseek ? 'disabled' : 'false'}
          onChange={value => update({ [fields.thinking]: value })} />}
        {efforts.length > 0 && <label className="annotation-label">{format === 'nested' ? 'reasoning.effort' : 'reasoning_effort'}
          <select className="desktop-select" value={profile[fields.effort] ?? ''} onChange={e => update({ [fields.effort]: (e.target.value || undefined) as ReasoningEffort | undefined })}>
            <option value="">Не задано</option>{efforts.map(effort => <option key={effort}>{effort}</option>)}
          </select>
        </label>}
        {deepseek && <p className="model-thinking-wide text-xs text-stone-500">При выборе режима сервер отдаёт приоритет <code>thinking.type</code>.</p>}
      </>}
    </fieldset>
    <details className="model-generation-details model-thinking-wide">
      <summary className="cursor-pointer text-xs font-semibold text-stone-700">Параметры семплирования</summary>
      <div className="model-sampling-fields">
        <label className="annotation-label">temperature
          <NumberSetting name={fields.temperature} bounds={temperatureBounds} value={profile[fields.temperature]}
            onChange={value => update({ [fields.temperature]: value })} />
          <SamplingRange bounds={temperatureBounds} />
        </label>
        {samplingKeys.map(key => {
          const bounds = samplingParameters[key];
          return <label className="annotation-label" key={key}>{key}
            <NumberSetting name={key} bounds={bounds} value={sampling?.[key]}
              onChange={value => {
                const next = { ...sampling };
                if (value === undefined) delete next[key];
                else next[key] = value;
                update({ [fields.sampling]: next });
              }} />
            <SamplingRange bounds={bounds} hint={'hint' in bounds ? bounds.hint : undefined} />
          </label>;
        })}
      </div>
    </details>
    {!normalization && <fieldset className="model-generation-section model-thinking-wide">
      <legend className="px-1 font-mono text-xs text-stone-700">preserve_thinking</legend>
      <label className="annotation-label">Поле истории
        <select className="desktop-select" value={profile.reasoningReplay ?? ''} onChange={e => update({ reasoningReplay: (e.target.value || undefined) as ModelProfileInput['reasoningReplay'] })}>
          <option value="">Не задано</option>{reasoningReplayFields.map(field => <option key={field}>{field}</option>)}
        </select>
      </label>
      <ThinkingSwitch label="chat_template_kwargs.preserve_thinking" value={profile.preserveThinking} enabled="true" disabled="false"
        onChange={value => update({ preserveThinking: value })} />
      <p className="text-xs text-stone-500">Параметр шаблона llama.cpp для запросов с историей диалога.</p>
    </fieldset>}
  </div>;
}

export function ModelGenerationSettings({ profile, update }: {
  profile: ModelProfileInput; update: (patch: Partial<ModelProfileInput>) => void;
}) {
  const [active, setActive] = useState<GenerationTarget>('reply');
  const id = useId();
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

  return <div className="mt-2 grid gap-3">
    <div className="model-thinking-fields">
      <label className="annotation-label">Контекст, токены
        <input required type="number" min={512} max={4194304} className="desktop-select" value={profile.contextSize} onChange={e => update({ contextSize: Number(e.target.value) })} />
      </label>
      <label className="annotation-label">Аудиовход WAV
        <span className="model-audio-control">
          Отправлять WAV на сервер
          <input type="checkbox" role="switch" aria-label="Отправлять WAV на сервер" className="model-audio-switch" checked={profile.audio}
            onChange={e => update({ audio: e.target.checked })} />
        </span>
      </label>
    </div>
    <div role="tablist" aria-label="Назначение запроса" className="model-generation-tabs">
      {targets.map(target => <button key={target} type="button" role="tab" id={`${id}-tab-${target}`}
        aria-selected={active === target} aria-controls={`${id}-panel-${target}`} tabIndex={active === target ? 0 : -1}
        onClick={() => setActive(target)} onKeyDown={e => {
          let next: GenerationTarget;
          if (e.key === 'Home') next = 'reply';
          else if (e.key === 'End') next = 'normalization';
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') next = target === 'reply' ? 'normalization' : 'reply';
          else return;
          e.preventDefault();
          setActive(next);
          document.getElementById(`${id}-tab-${next}`)?.focus();
        }}>{targetLabels[target]}</button>)}
    </div>
    {targets.map(target => <div key={target} role="tabpanel" hidden={active !== target} id={`${id}-panel-${target}`} aria-labelledby={`${id}-tab-${target}`}>
      <fieldset disabled={active !== target} className="model-thinking-layout min-w-0">
        <GenerationSection target={target} profile={profile} update={update} changeFormat={changeFormat} />
        <ModelRequestPreview profile={profile} target={target} />
      </fieldset>
    </div>)}
  </div>;
}
