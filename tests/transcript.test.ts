import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RealtimeMessageItem } from '@openai/agents/realtime';
import { syncHistory } from '@/app/lib/transcript';
import type { TranscriptItem } from '@/app/types';

function message(itemId: string, title: string): TranscriptItem {
  return {
    type: 'MESSAGE',
    itemId,
    title,
    status: 'DONE',
    expanded: false,
    isHidden: false,
    timestamp: '12:00',
    createdAtMs: 0,
  };
}

function audio(itemId: string, transcript: string | null): RealtimeMessageItem {
  return {
    type: 'message',
    role: 'user',
    itemId,
    status: 'completed',
    content: [{ type: 'input_audio', transcript }],
  };
}

test('history updates change only matching message titles and preserve display decisions', () => {
  const items: TranscriptItem[] = [
    message('earlier', 'Previous call'),
    { ...message('hidden', 'Transcribing'), isHidden: true },
    { ...message('local', 'Lookup'), type: 'BREADCRUMB', expanded: true },
    { ...message('reply', 'Partial'), sources: [{ title: 'Source', url: 'https://example.org' }] },
  ];
  const history: RealtimeMessageItem[] = [
    audio('local', 'Other'),
    {
      type: 'message',
      role: 'assistant',
      itemId: 'reply',
      status: 'completed',
      content: [
        { type: 'output_audio', transcript: 'Final' },
        { type: 'output_text', text: 'answer' },
      ],
    },
    audio('hidden', 'Bystander'),
    audio('missing', 'New'),
  ];
  const next = syncHistory(items, history);
  assert.deepEqual(next, [
    items[0],
    { ...items[1], title: 'Bystander' },
    items[2],
    { ...items[3], title: 'Final\nanswer' },
  ]);
  assert.equal(next[0], items[0]);
  assert.equal(next[2], items[2]);
  assert.equal(items[3].title, 'Partial');
  assert.equal(syncHistory(next, history), next);
});

test('empty history text preserves placeholders and streamed text without a redraw', () => {
  const items = [message('a', '[inaudible]'), message('b', 'In progress')];
  assert.equal(syncHistory(items, [audio('a', '  '), audio('b', null)]), items);
  assert.equal(syncHistory(items, []), items);
});
