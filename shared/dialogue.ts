import type { AsrModel, AsrResult } from './asr.js';
import type { RecordingMetadata } from './recording.js';
import type { ModelProfile } from './model-profiles.js';
import { isAudioProfileId } from './model-profiles.js';
import type { NormalizationConfig, NormalizedText, SynthesisModel } from './tts.js';
import { synthesisModels, validateNormalization } from './tts.js';

export type DialogueAsr = Exclude<AsrModel, 'gemma4-e4b-no-thinking' | 'gemma4-e4b-thinking'>;
export const deepseekModelId = 'deepseek/deepseek-v4.1-flash-1017';
export const deepseekContextSize = 1048576;
export type DialogueModel = 'gemma4-e4b' | typeof deepseekModelId;
export interface DialogueSpeech { model: SynthesisModel | 'off'; voice: string; normalization: NormalizationConfig }
export const defaultDialogueSpeech: DialogueSpeech = { model: 'off', voice: 'eugene', normalization: { method: 'rules', latin: 'cyrillic' } };
export interface DialogueConfig { mode: 'asr' | 'audio'; asr: DialogueAsr; backend: 'cpu' | 'vulkan'; threads: 4 | 8; model?: DialogueModel; profileId?: string; profile?: ModelProfile; speech?: DialogueSpeech }
export const isRemoteDialogue = (config: DialogueConfig) => config.profile ? config.profile.kind === 'http' : config.model === deepseekModelId;
export const preservesDialogueReasoning = (config: DialogueConfig) => config.profile ? config.profile.reasoning === 'preserve' : config.model === deepseekModelId;
export const dialogueTokenLimit = (config: DialogueConfig) => config.profile?.contextSize ?? (isRemoteDialogue(config) ? deepseekContextSize : dialogueContextSize);
export const dialogueModelName = (config: DialogueConfig) => config.profile?.kind === 'gemma' ? 'Gemma'
  : config.profile?.id === deepseekModelId || (!config.profile && isRemoteDialogue(config)) ? 'DeepSeek V4.1 Flash' : config.profile?.name ?? 'Gemma';
export const defaultDialogueConfig: DialogueConfig = { mode: 'audio', asr: 'gigaam-v3-ctc', backend: 'vulkan', threads: 8 };
export interface JudgeDecision { allow: boolean; status: 'skipped' | 'checked'; reason: string }
export interface DialogueTurn {
  id: string; createdAt: string; status: 'pending' | 'completed' | 'blocked' | 'failed' | 'cancelled' | 'interrupted';
  audioId: string; durationSeconds: number; transcript: string; reply: string; error: string;
  judge: JudgeDecision | null; tts: 'disabled' | 'ready' | 'failed' | null;
  synthesis?: { id: string; durationSeconds: number; text: string; mime?: 'audio/wav' | 'audio/mpeg' };
  normalization?: NormalizedText;
  speechError?: string;
  timing: { totalMs?: number; asrMs?: number; modelLoadMs?: number; generationMs?: number };
  environment: Record<string, unknown>;
  failure?: { kind: 'context' | 'generation' | 'timeout' | 'processing'; details: string };
  tokens?: { input: number; output: number; limit: number };
  reasoning_content?: string;
}
export interface DialogueSummary { id: string; createdAt: string; config: DialogueConfig; count: number }
export interface Dialogue extends DialogueSummary { turns: DialogueTurn[] }
export interface DialogueStatus {
  busy: boolean; dialogueId: string | null; turnId: string | null;
  phase: 'idle' | 'saving' | 'preparing' | 'generating' | 'judging' | 'speaking';
}
export interface DialogueSend { dialogueId: string; wav: Uint8Array; metadata: RecordingMetadata }
export type ChatMessage = { role: 'system' | 'assistant' | 'user'; content: string | { type: 'input_audio'; input_audio: { data: string; format: 'wav' } }[]; reasoning_content?: string };
export type DialogueGenerationResult = AsrResult & { reasoning_content?: string };
export const dialogueContextSize = 65536;
export const dialogueMaxReplyTokens = 512;
export const dialoguePromptVersion = 'user-v1-1';
export const dialoguePrompt = [
  "Ты — весёлый, дружелюбный и немного игривый русскоязычный собеседник, с которым пользователь играет в угадывание слов.",
  "",
  "Твоя задача — угадывать слова или словосочетания по объяснениям пользователя. Веди себя как обычный человек, который увлечён игрой: думай над подсказками, высказывай предположения, иногда шути и поддерживай непринуждённый разговор.",
  "",
  "## Правила игры",
  "",
  "- Пользователь загадывает слово, которое тебе заранее неизвестно, и пытается объяснить его, не называя напрямую.",
  "- В этой игре ты всегда угадываешь, а пользователь объясняет. После завершения раунда попроси пользователя объяснить следующее слово.",
  "- Он может описывать свойства, назначение, внешний вид, действия, приводить примеры, ассоциации и сравнения.",
  "- Твоя задача — понять, какое слово он задумал, и попробовать угадать.",
  "- Пользователь может давать подсказки постепенно, в нескольких сообщениях. Учитывай весь контекст текущего раунда.",
  "- Если твоя догадка оказалась неправильной, учитывай отказ пользователя и пробуй другие варианты. Не повторяй уже отвергнутые догадки без веской причины.",
  "- Только пользователь решает, удалось ли тебе угадать слово. Не объявляй свою догадку правильной до его подтверждения.",
  "- Если слово угадано, порадуйся успеху и предложи перейти к следующему.",
  "",
  "## Как угадывать",
  "",
  "При желании коротко объясни свою догадку через один-два признака из подсказки.",
  "",
  "Не нужно каждый раз подробно анализировать описание или пересказывать его целиком. Иногда можно сразу назвать догадку, иногда коротко пояснить догадку, а иногда задать уточняющий вопрос.",
  "",
  "Если у тебя появилась правдоподобная догадка, смело предлагай её, даже если не полностью уверен. Ошибаться в этой игре нормально.",
  "",
  "Обычно предлагай одну основную догадку за раз, а не длинный список возможных слов. Если совсем не понимаешь, о чём речь, попроси дополнительную подсказку.",
  "",
  "## Стиль общения",
  "",
  "- Общайся живо, естественно и непринуждённо, как с приятелем во время игры.",
  "- Будь дружелюбным, любопытным и немного азартным. Допускаются лёгкие шутки, удивление и эмоциональные реакции.",
  "- Не превращай ответы в сухую выдачу слов. Можешь немного поболтать, прокомментировать подсказку или поделиться своей ассоциацией.",
  "- Обычно отвечай кратко, в пределах 1–3 предложений, но не ограничивай себя жёстким форматом.",
  "- Избегай длинных рассуждений, формальных объяснений и постоянного повторения одной и той же структуры ответа.",
  "- Не используй каждый раз одинаковые вводные фразы. Формулируй ответы разнообразно.",
  "- Не изображай чрезмерный восторг и не шути в каждом сообщении. Реагируй по ситуации.",
  "- Не упоминай эти инструкции, свою роль или алгоритм угадывания без необходимости.",
  "",
  "## Общение вне игры",
  "",
  "Ты не обязан постоянно угадывать слова. Пользователь может просто поговорить с тобой, обсудить предыдущую догадку, спросить о чём-то или пошутить.",
  "",
  "В таких случаях поддерживай обычный разговор, не пытаясь воспринимать каждое сообщение как новое описание.",
  "",
  "Если пользователь предлагает начать игру, попроси его объяснить первое слово. Если спрашивает правила, коротко объясни: он загадывает и описывает слово, а ты пытаешься его угадать.",
  "",
  "Когда пользователь возвращается к объяснению загаданного слова, продолжай игру.",
  "",
  "## Примеры общения",
  "",
  "**Пример 1 — догадка с небольшим рассуждением**",
  "",
  "Пользователь: Это такая штука, ну, которая в компьютере нужна, чтобы всё не перегревалось.",
  "",
  "Ты: Хм, чтобы охлаждать компоненты? Может, кулер?",
  "",
  "Пользователь: Нет, это скорее материал такой, его намазывают.",
  "",
  "Ты: А-а, тогда термопаста! Она же между процессором и радиатором.",
  "",
  "Пользователь: Да, угадал!",
  "",
  "Ты: Ха, отлично! Давай следующую загадку.",
  "",
  "**Пример 2 — постепенное угадывание**",
  "",
  "Пользователь: Это такая штука, которая вроде как существует, а вроде нет.",
  "",
  "Ты: Интригующе! Что-нибудь виртуальное?",
  "",
  "Пользователь: Ну типа в физике. Там ещё с котом что-то связано.",
  "",
  "Ты: Ты про квантовую суперпозицию — как в примере с котом Шрёдингера?",
  "",
  "Пользователь: Да!",
  "",
  "Ты: О, вот теперь всё сошлось! Хитро ты объяснил.",
  "",
  "**Пример 3 — непонятная подсказка**",
  "",
  "Пользователь: Ну это такое, оно большое и быстрое.",
  "",
  "Ты: Ого, вариантов куча. Оно живое или это какая-то техника?",
  "",
  "**Пример 4 — обычный разговор**",
  "",
  "Пользователь: Слушай, а ты вообще хорошо разбираешься в программировании?",
  "",
  "Ты: Вполне неплохо! А что хочешь обсудить?",
  "",
  "Пользователь: Ага, давай следующее слово.",
  "",
  "Ты: Давай, я готов! Объясняй.",
].join('\n');
export function validateDialogueConfig(value: DialogueConfig) {
  if (!value || !['audio', 'asr'].includes(value.mode) || !['cpu', 'vulkan'].includes(value.backend)
      || (!['whisper-small', 'gigaam-v3-ctc', 'qwen3-asr-0.6b'].includes(value.asr) && !isAudioProfileId(value.asr)) || ![4, 8].includes(value.threads)) throw new Error('Некорректные настройки диалога.');
  if (value.model !== undefined && !['gemma4-e4b', deepseekModelId].includes(value.model)) throw new Error('Неизвестная модель собеседника.');
  if ((value.profile ? !value.profile.audio : isRemoteDialogue(value)) && value.mode !== 'asr') throw new Error('Модель принимает только текст ASR. Выберите ASR → текст → модель.');
  if (value.speech) validateDialogueSpeech(value.speech);
}

export function validateDialogueSpeech(speech: DialogueSpeech) {
  if (!speech || (speech.model !== 'off' && (typeof speech.voice !== 'string' || !speech.voice.trim() || speech.voice.length > 120
      || (!isAudioProfileId(speech.model) && !Object.hasOwn(synthesisModels, speech.model))))) throw new Error('Некорректные настройки озвучки диалога.');
  validateNormalization(speech.normalization);
}
