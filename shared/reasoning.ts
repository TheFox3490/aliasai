export interface ReasoningData {
  reasoning_content?: string;
  reasoning_details?: unknown[];
}

export function reasoningDisplay(value?: ReasoningData): string {
  if (value?.reasoning_content?.trim()) return value.reasoning_content;
  const readable = value?.reasoning_details?.flatMap(part => {
    if (!part || typeof part !== 'object') return [];
    const { text, summary, type } = part as Record<string, unknown>;
    if (type === 'reasoning.encrypted') return [];
    return typeof text === 'string' && text.trim() ? [text] : typeof summary === 'string' && summary.trim() ? [summary] : [];
  });
  return [...new Set(readable)].join('\n\n');
}
