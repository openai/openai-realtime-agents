import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLastAssistantMessage } from './realtimeHistory.ts';

test('finds the latest assistant message without reordering session history', () => {
  const earlier = { type: 'message', role: 'assistant', itemId: 'earlier' };
  const latest = { type: 'message', role: 'assistant', itemId: 'latest' };
  const user = { type: 'message', role: 'user', itemId: 'user' };
  const history = [earlier, latest, user];

  assert.equal(extractLastAssistantMessage(history), latest);
  assert.deepEqual(history, [earlier, latest, user]);
  assert.equal(extractLastAssistantMessage(history), latest);
});
