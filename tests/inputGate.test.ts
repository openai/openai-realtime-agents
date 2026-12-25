import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInputGate, simulatedChecks } from '../src/app/input-gate/gate';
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

test('matches canonically equivalent wake phrases without rewriting the instruction', async (t) => {
  const sendMessage = t.mock.fn();
  const gate = createInputGate({ sendMessage }, simulatedChecks, async () => false);
  const command = 'Save Cafe\u0301 as written';
  for (const [phrase, spoken] of [
    ['Hey Café', 'hey Cafe\u0301'],
    ['Hey Cafe\u0301', 'hey Café'],
    ['ガイド', 'カ\u3099イド'],
  ]) {
    gate.enroll('Alex', phrase);
    assert.equal(await gate.submit({ ...alex, transcript: `${spoken}，${command}` }), 'accepted');
    assert.equal(
      await gate.submit({ ...alex, transcript: `${spoken}s, ${command}` }),
      'no-command',
    );
  }
  assert.deepEqual(
    sendMessage.mock.calls.map((call) => call.arguments),
    [[command], [command], [command]],
  );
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
