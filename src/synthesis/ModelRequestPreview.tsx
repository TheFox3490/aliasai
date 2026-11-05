import { useState } from 'react';
import { buildChatRequest } from '../../shared/chat-request';
import type { ChatMessage } from '../../shared/dialogue';
import type { ModelProfileInput } from '../../shared/model-profiles';

const sampleDialogue: ChatMessage[] = [
  { role: 'system', content: 'Угадывай слова по подсказкам.' },
  { role: 'user', content: 'У него есть стрелка.' },
  { role: 'assistant', content: 'Это компас?', reasoning_content: 'Стрелка может указывать на север.',
    reasoning_details: [{ type: 'reasoning.summary', summary: 'Сопоставление подсказки с догадкой.' }] },
  { role: 'user', content: 'Да, угадал!' },
];
const sampleNormalization: ChatMessage[] = [
  { role: 'system', content: 'Подготовь текст к озвучке.' },
  { role: 'user', content: 'В 2026 году мы записали 12 реплик.' },
];
const sampleAudio: ChatMessage = { role: 'user', content: [{ type: 'input_audio', input_audio: { data: '<WAV в base64>', format: 'wav' } }] };
const sampleAudioDialogue = sampleDialogue.map(message => message.role === 'user' ? sampleAudio : message);

function HighlightedJson({ value }: { value: object }) {
  const tokens = JSON.stringify(value, null, 2).split(/("(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/g);
  return <pre className="model-request-json" aria-label="JSON запроса" tabIndex={0}><code>
    {tokens.map((token, index) => {
      if (index % 2 === 0) return token;
      const kind = token.startsWith('"') ? (tokens[index + 1].trimStart().startsWith(':') ? 'key' : 'string') : 'literal';
      return <span key={index} className={`json-${kind}`}>{token}</span>;
    })}
  </code></pre>;
}

export function ModelRequestPreview({ profile, prototypePreserve }: { profile: ModelProfileInput; prototypePreserve?: boolean }) {
  const [sample, setSample] = useState<'chat' | 'audio' | 'normalization'>('chat');
  const mode = sample === 'audio' && !profile.audio ? 'chat' : sample;
  const independent = mode === 'normalization';
  const messages = independent ? sampleNormalization : mode === 'audio' ? sampleAudioDialogue : sampleDialogue;
  const { messages: wire, ...parameters } = buildChatRequest(messages, { ...profile, model: profile.model.trim() || '<ID модели>' }, undefined, independent);
  if (prototypePreserve !== undefined && !independent) {
    // Only the prototype simulates an independent template kwarg toggle.
    const { preserve_thinking: _preserve, ...kwargs } = parameters.chat_template_kwargs ?? {};
    parameters.chat_template_kwargs = prototypePreserve ? { ...kwargs, preserve_thinking: true }
      : Object.keys(kwargs).length ? kwargs : undefined;
  }
  return <section className="model-request-preview" aria-label="Пример запроса">
    <div className="model-request-heading">
      <div><h3 className="text-xs font-semibold text-stone-700">Пример запроса</h3>
        <p className="text-xs text-stone-500">Тело запроса с условными репликами</p></div>
      <select className="desktop-select" aria-label="Вид запроса для примера" value={mode} onChange={e => setSample(e.target.value as typeof sample)}>
        <option value="chat">Ответ · текст</option>
        {profile.audio && <option value="audio">Ответ · WAV</option>}
        <option value="normalization">Нормализация</option>
      </select>
    </div>
    <HighlightedJson value={{ ...parameters, messages: wire }} />
  </section>;
}
