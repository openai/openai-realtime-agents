import type { RealtimeItem } from '@openai/agents/realtime';
import type { TranscriptItem } from '../types';
import { extractMessageText } from './realtime';

// history_updated contains the entire SDK history. Apply it in a single state
// update, keeping local rows, visibility decisions and live deltas intact.
export function syncHistory(items: TranscriptItem[], history: RealtimeItem[]) {
  const titles = new Map<string, string>();
  for (const item of history) {
    if (item.type !== 'message') continue;
    const text = extractMessageText(item.content);
    if (text) titles.set(item.itemId, text);
  }
  let changed = false;
  const next = items.map((item) => {
    const title = titles.get(item.itemId);
    if (item.type !== 'MESSAGE' || !title || title === item.title) return item;
    changed = true;
    return { ...item, title };
  });
  return changed ? next : items;
}
