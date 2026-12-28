import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AudioCommits } from '@/app/lib/audioCommits';

const accepted = { type: 'input_audio_buffer.committed', item_id: 'audio' };

test('only a successful commit can request one reply', () => {
  const audio = new AudioCommits();
  const sent: string[] = [];
  const commit = () => audio.commit((id) => sent.push(id));
  assert.equal(audio.shouldReply(accepted), false);
  commit();
  assert.equal(audio.shouldReply({ type: 'error', error: { event_id: sent[0] } }), false);
  assert.equal(audio.shouldReply(accepted), false);
  commit();
  assert.equal(audio.shouldReply({ type: 'error', error: { event_id: 'unrelated' } }), false);
  assert.equal(audio.shouldReply(accepted), true);
  assert.equal(audio.shouldReply(accepted), false);
});

test('intervening text, automatic speech or another press supersedes pending audio', () => {
  const audio = new AudioCommits();
  const commit = () => audio.commit(() => {});
  commit();
  audio.interrupt();
  assert.equal(audio.shouldReply(accepted), false);
  commit();
  audio.shouldReply({ type: 'input_audio_buffer.speech_started', item_id: 'vad' });
  assert.equal(audio.shouldReply(accepted), false);
  commit();
  const rejected = commit();
  commit();
  audio.shouldReply({ type: 'error', error: { event_id: rejected } });
  assert.equal(audio.shouldReply(accepted), false);
  assert.equal(audio.shouldReply(accepted), true);
});
