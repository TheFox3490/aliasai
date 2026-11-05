import type { ChatMessage } from './dialogue.js';
import { generationSettings } from './model-profiles.js';
import type { ModelProfile, ReasoningEffort, ThinkingFormat } from './model-profiles.js';

type RequestProfile = Pick<ModelProfile, 'model' | 'thinkingFormat' | 'reasoningReplay' | 'contextSize'
  | 'maxTokens' | 'normalizationMaxTokens' | 'reasoningEffort' | 'normalizationReasoningEffort'>;

export function buildChatRequest(messages: ChatMessage[], profile: RequestProfile, maxTokens?: number, independent = false) {
  const replay = independent ? undefined : profile.reasoningReplay;
  const wire = messages.map(message => {
    const value = replay === 'reasoning_details' ? message.reasoning_details : message.reasoning_content;
    return { role: message.role, content: message.content,
      ...(replay && message.role === 'assistant' && value !== undefined ? { [replay]: value } : {}) };
  });
  const settings = generationSettings(profile, independent);
  const thinking = thinkingOptions(profile.thinkingFormat, settings.effort, replay !== undefined);
  return { model: profile.model, messages: wire, ...thinking, max_tokens: maxTokens ?? settings.maxTokens,
    temperature: 1, stream: false };
}

function thinkingOptions(format: ThinkingFormat | undefined, effort: ReasoningEffort, preserve: boolean): {
  reasoning_effort?: string; reasoning?: { effort: string }; thinking?: { type: 'enabled' | 'disabled' };
  chat_template_kwargs?: { enable_thinking?: boolean; preserve_thinking?: boolean };
} {
  const template = format === 'template' || format === 'qwen-template';
  const explicit = effort !== 'omit';
  if (template) {
    const kwargs = { ...(explicit ? { enable_thinking: effort !== 'none' } : {}),
      ...(format === 'qwen-template' && preserve ? { preserve_thinking: true } : {}) };
    return { ...(Object.keys(kwargs).length ? { chat_template_kwargs: kwargs } : {}),
      ...(format === 'qwen-template' && explicit && effort !== 'on' && effort !== 'none' ? { reasoning_effort: effort } : {}) };
  }
  if (!explicit) return {};
  if (format === 'nested') return { reasoning: { effort } };
  if (format === 'deepseek') return { thinking: { type: effort === 'none' ? 'disabled' : 'enabled' }, ...(effort !== 'none' ? { reasoning_effort: effort } : {}) };
  return { reasoning_effort: effort };
}
