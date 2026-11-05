import { deepseekProfile, gemmaProfile, thinkingEfforts } from '../shared/model-profiles.js';
import type { ModelProfile } from '../shared/model-profiles.js';
import type { DialogueConfig } from '../shared/dialogue.js';

type OldProfile = ModelProfile & { kind?: 'gemma' | 'managed' | 'http'; reasoning?: 'none' | 'preserve'; gguf?: string; projector?: string; backend?: string };
type OldDialogue = DialogueConfig & { model?: string; profile?: OldProfile };

export function migrateProfile(old: OldProfile): ModelProfile {
  const { kind, reasoning, gguf: _weights, projector: _projector, backend: _backend, ...profile } = old;
  if (kind === 'gemma') return { ...gemmaProfile, ...profile, endpoint: gemmaProfile.endpoint };
  if (kind === 'managed') delete profile.endpoint;
  const routerEndpoint = profile.endpoint ? new URL(profile.endpoint).origin === 'https://routerai.ru' : profile.id === deepseekProfile.id;
  if (profile.model === deepseekProfile.model && routerEndpoint) {
    return { ...deepseekProfile, ...profile, reasoningReplay: undefined };
  }
  if (reasoning === 'preserve') profile.reasoningReplay = 'reasoning_content';
  if (profile.id === gemmaProfile.id && profile.model === gemmaProfile.model
      && profile.endpoint === gemmaProfile.endpoint && thinkingEfforts('template').includes(profile.reasoningEffort ?? 'omit')
      && thinkingEfforts('template').includes(profile.normalizationReasoningEffort ?? 'omit')) profile.thinkingFormat = 'template';
  return profile;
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
