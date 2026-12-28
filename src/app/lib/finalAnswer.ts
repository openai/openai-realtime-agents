import type OpenAI from 'openai';

// A decision and its conditions can span multiple messages. Preserve the
// boundaries between messages and the original spacing within each one.
export function finalAnswerText(output: OpenAI.Responses.ResponseOutputItem[]) {
  if (!Array.isArray(output)) return '';
  const messages: string[] = [];
  for (const item of output) {
    if (
      item.type !== 'message' ||
      item.role !== 'assistant' ||
      (item.phase && item.phase !== 'final_answer')
    )
      continue;
    if ((item.status && item.status !== 'completed') || !Array.isArray(item.content)) return '';
    let text = '';
    for (const part of item.content) {
      if (part.type !== 'output_text' || typeof part.text !== 'string') return '';
      text += part.text;
    }
    messages.push(text);
  }
  return messages.join('\n').trim();
}
