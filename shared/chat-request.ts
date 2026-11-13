import type { ChatMessage } from './dialogue.js';
import { generationSettings, usesThinkingTemplate } from './model-profiles.js';
import type { GenerationProfile, ModelProfile, ThinkingFormat } from './model-profiles.js';

type RequestProfile = GenerationProfile & Pick<ModelProfile, 'model' | 'thinkingFormat' | 'reasoningReplay' | 'preserveThinking'>;

export function buildChatRequest(messages: ChatMessage[], profile: RequestProfile, maxTokens?: number, independent = false) {
  const replay = independent ? undefined : profile.reasoningReplay;
  const wire = messages.map(message => {
    const value = replay === 'reasoning_details' ? message.reasoning_details : message.reasoning_content;
    return { role: message.role, content: message.content,
      ...(replay && message.role === 'assistant' && value !== undefined ? { [replay]: value } : {}) };
  });
  const settings = generationSettings(profile, independent);
  const thinking = thinkingOptions(profile.thinkingFormat, settings, independent ? undefined : profile.preserveThinking);
  const limit = maxTokens ?? settings.maxTokens;
  return { model: profile.model, messages: wire, ...thinking, ...(limit === undefined ? {} : { max_tokens: limit }),
    ...settings.sampling, ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}), stream: false };
}

function thinkingOptions(format: ThinkingFormat | undefined, { effort, thinkingEnabled }: ReturnType<typeof generationSettings>, preserveThinking?: boolean): {
  reasoning_effort?: string; reasoning?: { effort: string }; thinking?: { type: 'enabled' | 'disabled' };
  chat_template_kwargs?: { enable_thinking?: boolean; preserve_thinking?: boolean };
} {
  const flatEffort = effort === undefined ? {} : { reasoning_effort: effort };
  const kwargs = {
    ...(usesThinkingTemplate(format) && thinkingEnabled !== undefined ? { enable_thinking: thinkingEnabled } : {}),
    ...(preserveThinking === undefined ? {} : { preserve_thinking: preserveThinking }),
  };
  return {
    ...(Object.keys(kwargs).length ? { chat_template_kwargs: kwargs } : {}),
    ...(format === 'deepseek' && thinkingEnabled !== undefined ? { thinking: { type: thinkingEnabled ? 'enabled' : 'disabled' } } : {}),
    ...(format === 'nested' ? (effort === undefined ? {} : { reasoning: { effort } }) : format === 'template' ? {} : flatEffort),
  };
}
