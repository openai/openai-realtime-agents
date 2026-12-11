import type { RealtimeItem } from '@openai/agents/realtime';

export function extractLastAssistantMessage(history: readonly RealtimeItem[] = []) {
  if (!Array.isArray(history)) return undefined;

  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    if (item.type === 'message' && item.role === 'assistant') return item;
  }
}
