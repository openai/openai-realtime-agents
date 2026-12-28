import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createInputGate,
  maxSimulatedWakePhraseLength,
  simulatedChecks,
} from '../src/app/input-gate/gate';
import { createNoteSession } from '../src/app/input-gate/session';

const alex = { speaker: 'Alex', transcript: 'GPT, review tomorrow' };
const bystander = { ...alex, speaker: 'Sam' };
const overlap = { ...alex, speaker: 'Overlap' };

test('requires enrollment, the same speaker and a standalone leading wake phrase', async (t) => {
  const sendMessage = t.mock.fn();
  const confirm = t.mock.fn(async () => true);
  const gate = createInputGate({ sendMessage }, simulatedChecks, confirm);
  assert.equal(await gate.submit(alex), 'disabled');
  assert.throws(() => gate.enroll('Alex', '  '));
  gate.enroll('Alex', 'GPT');
  assert.equal(await gate.submit(bystander), 'mismatch');
  for (const transcript of [
    'review tomorrow',
    'Ask GPT, review',
    'GPTs review',
    'GPT-4',
    'GPT,  ',
  ]) {
    assert.equal(await gate.submit({ ...alex, transcript }), 'no-command');
  }
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(sendMessage.mock.callCount(), 0);
  assert.equal(await gate.submit({ ...alex, transcript: '  gpt，明天 review' }), 'accepted');
  gate.enroll('Alex', '小助手');
  assert.equal(await gate.submit(alex), 'no-command');
  assert.equal(await gate.submit({ ...alex, transcript: '小助手，九点见' }), 'accepted');
  assert.deepEqual(
    sendMessage.mock.calls.map((call) => call.arguments),
    [['明天 review'], ['九点见']],
  );
});

test('matches case and canonical variants of a complete wake phrase in either direction', async () => {
  for (const [phrase, spoken] of [
    ['Hey Café', 'hey CAFE\u0301'],
    ['J\u030c', 'j\u030c'],
    ['ΣΟΣ', 'σοσ'],
    ['σος', 'σοσ'],
    ['ガイド', 'カ\u3099イト\u3099'],
    ['안녕', '안녕'],
    ['Hey,  Café!', 'hey,  cafe\u0301!'],
    ['ΣΟΣ, ΣΟΣ!', 'σοσ, σοσ!'],
    ['\u{2f800}', '丽'], // Two UTF-16 units decompose to one.
  ]) {
    for (const [enrolled, heard] of [
      [phrase, spoken],
      [spoken, phrase],
    ]) {
      const read = (transcript: string) =>
        simulatedChecks.readCommand({ ...alex, transcript }, enrolled);
      assert.equal(await read(`  ${heard}，: note`), 'note');
      assert.equal(await read(`${heard}s, note`), null);
      assert.equal(await read(`${heard}-4, note`), null);
      assert.equal(await read(`${heard}，  `), null);
    }
  }
});

test('matches Greek sigma variants in the wake phrase and preserves them in the note', async () => {
  const variants = ['ΣΟΣ', 'σος', 'σοσ'];
  const note = 'ΣΟΣ, σος  σοσ';
  const read = (enrolled: string, heard: string) =>
    simulatedChecks.readCommand({ ...alex, transcript: `${heard}, ${note}` }, enrolled);

  for (const enrolled of variants) {
    for (const heard of variants) {
      assert.equal(await read(enrolled, heard), note, `${enrolled} vs ${heard}`);
    }
  }

  // Compatibility normalization would accept lunate sigma (ϲ).
  assert.equal(await read('ΣΟΣ', 'σο\u03f2'), null);
  // Uppercasing the entire key would also match dotless ı to i.
  assert.equal(await read('Hi ΣΟΣ', 'H\u0131 σοσ'), null);
});

test('sigma folding applies only to the phrase and preserves the exact note for approval', async (t) => {
  const sendMessage = t.mock.fn();
  const note = 'ΣΟΣ, σος or σοσ?';
  const gate = createInputGate({ sendMessage }, simulatedChecks, async (text) => text === note);
  gate.enroll('Alex', 'ΣΟΣ');
  const transcript = `σοσ, ${note}`;
  assert.equal(await gate.submit({ ...bystander, transcript }), 'mismatch');
  assert.equal(await gate.submit({ ...overlap, transcript }), 'confirmed');
  assert.deepEqual(
    sendMessage.mock.calls.map((call) => call.arguments),
    [[note]],
  );
});

test('confirms and sends the original instruction after a decomposed wake phrase', async (t) => {
  const sendMessage = t.mock.fn();
  const confirm = t.mock.fn(async (text: string) => text === 'Save Cafe\u0301  and É');
  const gate = createInputGate({ sendMessage }, simulatedChecks, confirm);
  gate.enroll('Alex', 'Café');
  for (const transcript of ['Cafe, note', 'Ｃａｆé, note', 'Cafe\u0301\u200b, note']) {
    assert.equal(await gate.submit({ ...overlap, transcript }), 'no-command');
  }
  assert.equal(confirm.mock.callCount(), 0);
  const transcript = 'CAFE\u0301，Save Cafe\u0301  and É';
  assert.equal(await gate.submit({ ...bystander, transcript }), 'mismatch');
  assert.equal(await gate.submit({ ...overlap, transcript }), 'confirmed');
  assert.equal(confirm.mock.callCount(), 1);
  assert.deepEqual(
    sendMessage.mock.calls.map((call) => call.arguments),
    [['Save Cafe\u0301  and É']],
  );
});

test('limits the enrolled phrase without truncating a longer equivalent spelling or note', async () => {
  const phrase = '각'.repeat(maxSimulatedWakePhraseLength);
  const note = 'é'.repeat(maxSimulatedWakePhraseLength + 1);
  const clip = { ...alex, transcript: `${phrase.normalize('NFD')}, ${note}` };
  assert.equal(await simulatedChecks.readCommand(clip, ` ${phrase} `), note);
  const tooLong = `${phrase}x`;
  assert.equal(
    await simulatedChecks.readCommand({ ...alex, transcript: `${tooLong}, note` }, tooLong),
    null,
  );
});

test('bounds normalization even with long tokens and many internal separators', async (t) => {
  const normalize = t.mock.method(String.prototype, 'normalize');
  const token = `a${'\u0315'.repeat(4096)}${'\u0300'.repeat(4096)}`;
  assert.equal(await simulatedChecks.readCommand(alex, token), null);
  assert.equal(normalize.mock.callCount(), 0);
  assert.equal(
    await simulatedChecks.readCommand({ ...alex, transcript: `${token} note` }, 'GPT'),
    null,
  );
  assert.ok(normalize.mock.calls.every((call) => String(call.this).length <= 2 * 'GPT'.length));

  normalize.mock.resetCalls();
  const phrase = `${'A '.repeat(100)}Café`;
  const clip = { ...alex, transcript: `${phrase}, note` };
  assert.equal(await simulatedChecks.readCommand(clip, phrase), 'note');
  // At most two normalizations each for the phrase and the matching prefix.
  assert.ok(normalize.mock.callCount() <= 4);
});

test('uncertain speech requires explicit confirmation of that exact instruction', async (t) => {
  const sendMessage = t.mock.fn();
  const confirm = t.mock.fn(async (text: string) => text === 'review tomorrow');
  const gate = createInputGate({ sendMessage }, simulatedChecks, confirm);
  gate.enroll('Alex', 'GPT');
  assert.equal(await gate.submit({ ...overlap, transcript: 'background' }), 'no-command');
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(await gate.submit({ ...overlap, transcript: 'GPT, erase' }), 'declined');
  assert.equal(await gate.submit(overlap), 'confirmed');
  assert.equal(sendMessage.mock.callCount(), 1);
  assert.deepEqual(sendMessage.mock.calls[0].arguments, ['review tomorrow']);
});

test('local failures cannot forward a turn or fall back to manual approval', async (t) => {
  const sendMessage = t.mock.fn();
  const fail = async () => {
    throw new Error('offline');
  };
  const confirm = t.mock.fn(fail);
  for (const checks of [
    { ...simulatedChecks, matchSpeaker: fail },
    { ...simulatedChecks, readCommand: fail },
  ]) {
    const gate = createInputGate({ sendMessage }, checks, confirm);
    gate.enroll('Alex', 'GPT');
    assert.equal(await gate.submit(alex), 'unavailable');
  }
  assert.equal(confirm.mock.callCount(), 0);
  const gate = createInputGate({ sendMessage }, simulatedChecks, confirm);
  gate.enroll('Alex', 'GPT');
  assert.equal(await gate.submit(overlap), 'unavailable');
  assert.equal(sendMessage.mock.callCount(), 0);
});

test('reset invalidates pending checks and approvals even if the same user re-enrolls', async (t) => {
  const sendMessage = t.mock.fn();
  const gate = createInputGate({ sendMessage }, simulatedChecks, async () => true);
  gate.enroll('Alex', 'GPT');
  const checking = gate.submit(alex);
  gate.reset();
  assert.equal(await checking, 'disabled');

  const started = Promise.withResolvers<void>();
  const approval = Promise.withResolvers<boolean>();
  const pending = createInputGate({ sendMessage }, simulatedChecks, () => {
    started.resolve();
    return approval.promise;
  });
  pending.enroll('Alex', 'GPT');
  const result = pending.submit(overlap);
  await started.promise;
  pending.reset();
  assert.equal(await pending.submit(alex), 'disabled');
  pending.enroll('Alex', 'GPT');
  approval.resolve(true);
  assert.equal(await result, 'disabled');
  assert.equal(sendMessage.mock.callCount(), 0);
});

test('bystanders leave an SDK tool call alone and every write needs its own approval', async (t) => {
  const review = Promise.withResolvers<string>();
  const approval = Promise.withResolvers<boolean>();
  const writing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const write = t.mock.fn(async () => {
    writing.resolve();
    await finish.promise;
  });
  const approve = t.mock.fn(async (text: string) => {
    review.resolve(text);
    return approval.promise;
  });
  const session = createNoteSession('offline', approve, write);
  const transport = session.transport;
  const connect = t.mock.method(transport, 'connect', async () => {});
  t.mock.getter(transport, 'status', () => 'connected' as const);
  const send = t.mock.method(transport, 'sendMessage', () => {});
  const audio = t.mock.method(transport, 'sendAudio', () => {});
  const interrupt = t.mock.method(transport, 'interrupt', () => {});
  t.mock.method(transport, 'sendFunctionCallOutput', () => {});
  await session.connect({ apiKey: 'test-only' });
  t.after(() => session.close());
  const config = connect.mock.calls[0].arguments[0]?.initialSessionConfig;
  assert.ok(config && 'outputModalities' in config);
  assert.deepEqual(config.outputModalities, ['text']);
  const gate = createInputGate(session, simulatedChecks, async () => false);
  gate.enroll('Alex', 'GPT');
  assert.equal(await gate.submit(alex), 'accepted');

  function proposeNote(callId: string) {
    const done = new Promise<void>((resolve, reject) => {
      session.once('agent_tool_end', () => resolve());
      session.once('error', ({ error }) => reject(error));
    });
    const call = {
      type: 'function_call' as const,
      name: 'save_note',
      callId,
      responseId: `response-${callId}`,
      arguments: JSON.stringify({ text: 'review tomorrow' }),
    };
    transport.emit('function_call', call);
    return done;
  }

  const saving = proposeNote('first');
  assert.equal(await review.promise, 'review tomorrow');
  assert.equal(await gate.submit(bystander), 'mismatch');
  assert.equal(write.mock.callCount(), 0);
  approval.resolve(true);
  await writing.promise;
  assert.equal(await gate.submit(bystander), 'mismatch');
  assert.equal(send.mock.callCount(), 1);
  assert.equal(send.mock.calls[0].arguments[0], 'review tomorrow');
  assert.equal(audio.mock.callCount(), 0);
  assert.equal(interrupt.mock.callCount(), 0);
  finish.resolve();
  await saving;
  assert.deepEqual(write.mock.calls[0].arguments, ['review tomorrow']);
  approve.mock.mockImplementation(async () => false);
  await proposeNote('second');
  assert.equal(approve.mock.callCount(), 2);
  assert.equal(write.mock.callCount(), 1);
});
