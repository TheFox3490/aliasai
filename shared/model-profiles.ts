export const gemmaProfileId = 'gemma4-e4b';
export const deepseekProfileId = 'deepseek/deepseek-v4.1-flash-1017';

export interface ModelProfile {
  id: string;
  name: string;
  kind: 'gemma' | 'managed' | 'http';
  model: string;
  contextSize: number;
  audio: boolean;
  reasoning: 'none' | 'preserve';
  endpoint?: string;
  gguf?: string;
  projector?: string;
  backend?: 'cpu' | 'vulkan';
}

export interface ModelProfileInput extends Omit<ModelProfile, 'id' | 'kind'> {
  id?: string;
  kind: 'managed' | 'http';
  key?: string;
}

export const gemmaProfile: ModelProfile = { id: gemmaProfileId, name: 'Gemma 4 E4B · локально', kind: 'gemma', model: gemmaProfileId, contextSize: 65536, audio: true, reasoning: 'none' };
export const deepseekProfile: ModelProfile = { id: deepseekProfileId, name: 'DeepSeek V4.1 Flash · RouterAI', kind: 'http', model: deepseekProfileId, contextSize: 1048576, audio: false, reasoning: 'preserve' };
