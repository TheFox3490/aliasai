import { deepseekProfile, gemmaProfile, generationFields, thinkingEfforts, usesThinkingTemplate } from '../shared/model-profiles.js';
import type { ModelProfile, ReasoningEffort } from '../shared/model-profiles.js';
import type { DialogueConfig } from '../shared/dialogue.js';

type OldEffort = ReasoningEffort | 'omit' | 'on';
type OldGenerationProfile = Omit<ModelProfile, 'reasoningEffort' | 'normalizationReasoningEffort'> & {
  reasoningEffort?: OldEffort; normalizationReasoningEffort?: OldEffort;
};
type OldProfile = OldGenerationProfile & { kind?: 'gemma' | 'managed' | 'http'; reasoning?: 'none' | 'preserve'; gguf?: string; projector?: string; backend?: string };
type OldDialogue = DialogueConfig & { model?: string; profile?: OldProfile };

export function migrateProfile(old: OldProfile): ModelProfile {
  const { kind, reasoning, gguf: _weights, projector: _projector, backend: _backend, ...profile } = old;
  if (kind === 'gemma') return migrateGenerationProfile({ ...gemmaProfile, ...profile, endpoint: gemmaProfile.endpoint });
  if (kind === 'managed') delete profile.endpoint;
  const routerEndpoint = profile.endpoint ? new URL(profile.endpoint).origin === 'https://routerai.ru' : profile.id === deepseekProfile.id;
  if (profile.model === deepseekProfile.model && routerEndpoint) {
    return migrateGenerationProfile({ ...deepseekProfile, ...profile, reasoningReplay: undefined });
  }
  if (reasoning === 'preserve') profile.reasoningReplay = 'reasoning_content';
  const oldTemplateValues = [undefined, 'omit', 'none', 'on'];
  if (profile.id === gemmaProfile.id && profile.model === gemmaProfile.model && profile.endpoint === gemmaProfile.endpoint
      && oldTemplateValues.includes(profile.reasoningEffort) && oldTemplateValues.includes(profile.normalizationReasoningEffort)) profile.thinkingFormat = 'template';
  return migrateGenerationProfile(profile);
}

export function migrateGenerationProfile(old: OldGenerationProfile): ModelProfile {
  const { reasoningEffort: _reply, normalizationReasoningEffort: _normalization, ...base } = old;
  const profile: ModelProfile = base;
  const format = profile.thinkingFormat;
  if (format === 'qwen-template' && profile.reasoningReplay && profile.preserveThinking === undefined) profile.preserveThinking = true;
  for (const fields of Object.values(generationFields)) {
    const effort = old[fields.effort];
    if (effort === undefined || effort === 'omit') continue;
    if (usesThinkingTemplate(format) || format === 'deepseek') {
      profile[fields.thinking] ??= effort !== 'none';
      if (effort === 'none') continue;
    }
    if (effort !== 'on' && thinkingEfforts(format).includes(effort)) profile[fields.effort] = effort;
  }
  return profile;
}

export function migrateDialogueGeneration(config: DialogueConfig): DialogueConfig {
  return config.profile ? { ...config, profile: migrateGenerationProfile(config.profile) } : config;
}

export function migrateDialogue(old: OldDialogue, lookup: (id: string) => ModelProfile | undefined, historical = false): DialogueConfig {
  const id = old.profile?.id ?? old.profileId ?? old.model ?? gemmaProfile.id;
  const snapshot = old.profile && migrateProfile(old.profile);
  const managed = old.profile?.kind === 'managed';
  const profile = historical && managed ? undefined : (managed ? undefined : snapshot) ?? lookup(id);
  const connected = profile && (profile.endpoint || profile.id === deepseekProfile.id);
  return { mode: old.mode, asr: old.asr, speech: old.speech,
    ...(connected ? { profileId: profile.id, profile } : { unresolvedProfile: snapshot?.name ?? profile?.name ?? id }) };
}
