import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { RunContext } from '@openai/agents';
import {
  OpenAIRealtimeWebRTC,
  type RealtimeClientMessage,
  RealtimeSession,
} from '@openai/agents/realtime';
import { NextRequest } from 'next/server';
import { getNextResponseFromSupervisor } from '@/app/agentConfigs/chatSupervisor/supervisorAgent';
import { customerServiceRetailScenario } from '@/app/agentConfigs/customerServiceRetail';
import { returnsAgent } from '@/app/agentConfigs/customerServiceRetail/returns';
import { createModerationGuardrail, GuardrailUnavailable } from '@/app/agentConfigs/guardrails';
import { greeterAgent, haikuWriterAgent } from '@/app/agentConfigs/simpleHandoff';
import { WebSearchTurn, webSearchAgent } from '@/app/agentConfigs/webSearch';
import { POST as responsesRoute } from '@/app/api/responses/route';
import { POST as sessionRoute } from '@/app/api/session/route';
import { AddressedSpeechTransport, isAddressed } from '@/app/lib/addressedSpeech';
import { getModels } from '@/app/lib/models';
import {
  connectRealtime,
  extractMessageText,
  fetchEphemeralKey,
  getToolHistory,
  realtimeOptions,
  SessionSetupError,
  setTurnMode,
} from '@/app/lib/realtime';

process.env.OPENAI_API_KEY = 'test-only';
process.env.OPENAI_BASE_URL = 'https://example.invalid/v1';
delete process.env.DEMO_ORIGIN;
for (const role of ['REALTIME', 'TRANSCRIPTION', 'SUPERVISOR', 'GUARDRAIL', 'RETURNS']) {
  delete process.env[`OPENAI_${role}_MODEL`];
}

const demoOrigin = 'http://localhost:3000';
function postSession(headers: HeadersInit = { origin: demoOrigin }) {
  return sessionRoute(
    new NextRequest(`${demoOrigin}/api/session`, {
      method: 'POST',
      headers,
    }),
  );
}

const jsonHeaders = { origin: demoOrigin, 'content-type': 'application/json' };
function postResponses(body: unknown, headers: HeadersInit = jsonHeaders, base = demoOrigin) {
  return responsesRoute(
    new NextRequest(`${base}/api/responses`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
  );
}

function forwardResponses(init: RequestInit) {
  const headers = new Headers(init.headers);
  headers.set('origin', demoOrigin);
  return responsesRoute(
    new NextRequest(`${demoOrigin}/api/responses`, {
      ...init,
      headers,
      signal: init.signal ?? undefined,
    }),
  );
}

// Simulate the browser peer, keeping the SDK's SDP exchange, serializer and event parser.
class LocalChannel extends EventTarget {
  sent: RealtimeClientMessage[] = [];
  readyState = 'open';
  firstUpdate = Promise.withResolvers<void>();

  send(data: string) {
    const event = JSON.parse(data);
    this.sent.push(event);
    if (event.type === 'session.update') {
      this.firstUpdate.resolve();
    }
  }
  receive(event: RealtimeClientMessage) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  }
  close() {
    this.readyState = 'closed';
  }
}

function mockBrowser(t: TestContext) {
  const channel = new LocalChannel();
  class LocalPeer {
    createDataChannel() {
      return channel;
    }
    senders: { track: MediaStreamTrack }[] = [];
    addTrack(track: MediaStreamTrack) {
      this.senders.push({ track });
    }
    getSenders() {
      return this.senders;
    }
    createOffer() {
      return { sdp: 'fixture offer' };
    }
    setLocalDescription() {}
    setRemoteDescription(answer: RTCSessionDescriptionInit) {
      assert.equal(answer.sdp, 'fixture answer');
      channel.dispatchEvent(new Event('open'));
    }
    close() {}
  }
  const stop = t.mock.fn();
  const track = { kind: 'audio', enabled: true, stop };
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getAudioTracks: () => [track] }) },
  });
  t.after(() => {
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  });
  const previousPeer = globalThis.RTCPeerConnection;
  Object.assign(globalThis, { RTCPeerConnection: LocalPeer });
  t.after(() => {
    globalThis.RTCPeerConnection = previousPeer;
  });
  return { channel, track, stop };
}

test('mint and connect agree, transcribe a turn and route an SDK handoff', async (t) => {
  const { channel, track, stop } = mockBrowser(t);
  let minted: unknown;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/session') {
      assert.equal(init.method, 'POST');
      const response = await postSession();
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      return response;
    }
    if (String(url) === 'https://api.openai.com/v1/realtime/calls') {
      assert.equal(init.body, 'fixture offer');
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ek_fixture');
      return new Response('fixture answer');
    }
    assert.equal(url, 'https://example.invalid/v1/realtime/client_secrets');
    minted = JSON.parse(String(init.body)).session;
    return Response.json({
      value: 'ek_fixture',
      expires_at: Math.floor(Date.now() / 1000) + 600,
      session: minted,
    });
  });
  const transport = new OpenAIRealtimeWebRTC({
    audioElement: {} as HTMLAudioElement,
  });
  const models = getModels();
  const session = new RealtimeSession(greeterAgent, {
    transport,
    ...realtimeOptions(models, 'pushToTalk'),
  });
  t.after(() => session.close());
  const connecting = connectRealtime(session, models);
  await channel.firstUpdate.promise;
  const initial = channel.sent[0].session;
  assert.deepEqual(minted, {
    type: 'realtime',
    model: 'gpt-realtime-2.1',
    audio: { input: { transcription: { model: 'gpt-live-transcribe' }, turn_detection: null } },
  });
  assert.equal(initial.model, minted.model);
  assert.deepEqual(initial.audio.input.transcription, minted.audio.input.transcription);
  assert.equal(initial.audio.output.voice, 'sage');
  assert.equal(initial.audio.input.turn_detection, null);
  channel.receive({ type: 'session.updated', session: initial });
  await connecting;

  setTurnMode(session, false);
  assert.equal(channel.sent.at(-1)?.session.audio.input.turn_detection.type, 'server_vad');
  assert.equal(channel.sent.at(-1)?.session.audio.input.turn_detection.create_response, true);
  assert.equal(channel.sent.at(-1)?.session.audio.input.turn_detection.interrupt_response, true);
  assert.equal(track.enabled, true);
  await session.updateAgent(greeterAgent);
  assert.equal(channel.sent.at(-1)?.session.audio.input.turn_detection.type, 'server_vad');
  setTurnMode(session, true);
  assert.equal(channel.sent.at(-1)?.session.audio.input.turn_detection, null);
  assert.equal(track.enabled, false);

  channel.receive({
    type: 'conversation.item.added',
    item: { id: 'user', role: 'user', type: 'message', content: [{ type: 'input_audio' }] },
  });
  channel.receive({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'user',
    transcript: 'A haiku please',
  });
  const user = session.history[0];
  assert.ok(user.type === 'message' && user.role === 'user');
  assert.equal(extractMessageText(user.content), 'A haiku please');
  channel.receive({
    type: 'conversation.item.done',
    previous_item_id: 'user',
    item: {
      id: 'assistant',
      role: 'assistant',
      type: 'message',
      content: [{ type: 'output_audio', transcript: 'Gladly!' }],
    },
  });
  const assistant = session.history[1];
  assert.ok(assistant.type === 'message' && assistant.role === 'assistant');
  assert.equal(extractMessageText(assistant.content), 'Gladly!');

  const handoff = initial.tools.find((tool: { name: string }) =>
    tool.name.startsWith('transfer_to_'),
  );
  const nextAgent = new Promise<string>((resolve, reject) => {
    session.on('agent_handoff', (_ctx, _from, to) => resolve(to.name));
    session.on('error', reject);
  });
  channel.receive({
    type: 'response.output_item.done',
    response_id: 'resp',
    item: {
      id: 'item',
      type: 'function_call',
      name: handoff.name,
      status: 'completed',
      arguments: '{}',
      call_id: 'call',
    },
  });
  assert.equal(await nextAgent, haikuWriterAgent.name);
  const handoffUpdate = channel.sent.findLast((event) => event.type === 'session.update');
  assert.equal(handoffUpdate?.session.instructions, haikuWriterAgent.instructions);
  assert.equal(handoffUpdate?.session.audio.input.turn_detection, null);
  assert.equal(track.enabled, false);
  assert.ok(channel.sent.some((event) => event.item?.call_id === 'call'));
  session.close();
  assert.equal(channel.readyState, 'closed');
  assert.equal(stop.mock.callCount(), 1);
});

test('the browser can resume connect between listeners for the same acknowledgement', async (t) => {
  mockBrowser(t);
  const transport = new OpenAIRealtimeWebRTC({ audioElement: {} as HTMLAudioElement });
  const session = new RealtimeSession(greeterAgent, { transport });
  t.mock.getter(transport, 'status', () => 'connected');
  t.mock.method(session, 'connect', async () => {
    // The first data-channel listener resolves connect. The second emits the event.
    queueMicrotask(() =>
      queueMicrotask(() => transport.emit('session.updated', { type: 'session.updated' })),
    );
  });
  await connectRealtime(session, getModels());
});

for (const failure of ['missing acknowledgement', 'disconnect after acknowledgement']) {
  test(`setup fails before the greeting on ${failure}`, async (t) => {
    const { channel } = mockBrowser(t);
    const models = getModels();
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      url === '/api/session'
        ? Response.json({ value: 'ek_fixture', models })
        : new Response('fixture answer'),
    );
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const session = new RealtimeSession(greeterAgent, {
      transport: new OpenAIRealtimeWebRTC({ audioElement: {} as HTMLAudioElement }),
      ...realtimeOptions(models, 'automatic'),
    });
    t.after(() => session.close());
    const connecting = connectRealtime(session, models);
    await channel.firstUpdate.promise;
    channel.receive({ type: 'session.created', session: channel.sent[0].session });
    if (failure === 'missing acknowledgement') {
      // The SDK resolves connect() on timeout even without session.updated.
      t.mock.timers.tick(5_000);
    } else {
      channel.receive({ type: 'session.updated', session: channel.sent[0].session });
      channel.close();
      channel.dispatchEvent(new Event('close'));
    }
    const rejected = assert.rejects(connecting, SessionSetupError);
    await nextTick();
    t.mock.timers.tick(0);
    await rejected;
  });
}

test('late or duplicate Realtime calls cannot start another paid lookup or reply', async (t) => {
  const { channel } = mockBrowser(t);
  const queries: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== '/api/responses') return new Response('fixture answer');
    queries.push(JSON.parse(String(init.body)).query);
    return Response.json({
      answer: 'Tuesday.',
      sources: [{ title: 'Schedule', url: 'https://example.org' }],
    });
  });
  const searchTurn = new WebSearchTurn();
  const session = new RealtimeSession(webSearchAgent, {
    transport: new OpenAIRealtimeWebRTC({ audioElement: {} as HTMLAudioElement }),
    ...realtimeOptions(getModels(), 'pushToTalk'),
    context: { searchTurn },
  });
  t.after(() => session.close());
  searchTurn.bind(session, false);
  const connecting = session.connect({ apiKey: 'ek_fixture' });
  await channel.firstUpdate.promise;
  channel.receive({ type: 'session.updated', session: channel.sent[0].session });
  await connecting;

  const lookup = (responseId: string, query: string) =>
    channel.receive({
      type: 'response.output_item.done',
      response_id: responseId,
      item: {
        type: 'function_call',
        name: 'searchWeb',
        status: 'completed',
        id: `item-${query}`,
        call_id: query,
        arguments: query === 'malformed' ? '{}' : JSON.stringify({ query }),
      },
    });
  const old = searchTurn.request();
  session.transport.requestResponse?.(old);
  searchTurn.reset();
  session.interrupt();
  const current = searchTurn.request();
  session.transport.requestResponse?.(current);
  channel.receive({ type: 'response.created', response: { id: 'old', ...old } });
  lookup('old', 'interrupted');
  await nextTick();
  assert.deepEqual(queries, []);
  channel.receive({
    type: 'response.done',
    response: { id: 'old', status: 'cancelled', output: [] },
  });
  await nextTick();
  assert.deepEqual(
    channel.sent.filter((e) => e.type === 'response.create').map((e) => e.response),
    [old, current],
  );
  channel.receive({ type: 'response.created', response: { id: 'new', ...current } });
  lookup('old', 'late');
  lookup('new', 'valid');
  lookup('new', 'duplicate');
  lookup('new', 'malformed');
  await nextTick();
  assert.deepEqual(queries, []);
  channel.receive({
    type: 'response.done',
    response: { id: 'new', status: 'completed', output: [] },
  });
  await nextTick();
  const reply = channel.sent.findLast((e) => e.type === 'response.create')?.response;
  assert.deepEqual(reply, { tool_choice: 'none', metadata: { search_reply_to: 'new' } });
  const cancellations = () => channel.sent.filter((e) => e.type === 'response.cancel').length;
  const before = cancellations();
  channel.receive({ type: 'response.created', response: { id: 'followup', ...reply } });
  assert.equal(cancellations(), before);
  lookup('followup', 'retry');
  channel.receive({
    type: 'response.done',
    response: { id: 'followup', status: 'completed', output: [] },
  });
  await nextTick();
  assert.deepEqual(queries, ['valid']);
  assert.equal(channel.sent.filter((e) => e.type === 'response.create').length, 3);
  assert.equal(
    channel.sent.filter(
      (e) => e.item?.type === 'function_call_output' && JSON.parse(e.item.output).cancelled,
    ).length,
    5,
  );

  channel.receive({ type: 'input_audio_buffer.speech_started', item_id: 'spoken' });
  channel.receive({ type: 'input_audio_buffer.committed', item_id: 'spoken' });
  channel.receive({ type: 'response.created', response: { id: 'next' } });
  lookup('new', 'valid');
  lookup('next', 'second');
  channel.receive({
    type: 'response.done',
    response: { id: 'next', status: 'completed', output: [] },
  });
  await nextTick();
  assert.deepEqual(queries, ['valid', 'second']);
  assert.equal(channel.sent.filter((e) => e.type === 'response.create').length, 4);

  const delayed = channel.sent.findLast((e) => e.type === 'response.create')?.response;
  searchTurn.reset();
  session.interrupt();
  const last = searchTurn.request();
  session.transport.requestResponse?.(last);
  channel.receive({ type: 'response.created', response: { id: 'answer', ...delayed } });
  assert.equal(cancellations(), before + 1);
  channel.receive({
    type: 'response.done',
    response: { id: 'answer', status: 'cancelled', output: [] },
  });
  await nextTick();
  assert.deepEqual(channel.sent.findLast((e) => e.type === 'response.create')?.response, last);
  channel.receive({ type: 'response.created', response: { id: 'last', ...last } });
  lookup('last', 'cancel-before-done');
  await nextTick();
  searchTurn.reset();
  session.interrupt();
  channel.receive({
    type: 'response.done',
    response: { id: 'last', status: 'cancelled', output: [] },
  });
  await nextTick();
  assert.deepEqual(queries, ['valid', 'second']);
  assert.equal(channel.sent.filter((e) => e.type === 'response.create').length, 5);
});

test('truncated search arguments report failure only for a completed, current turn', async (t) => {
  const { channel } = mockBrowser(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('fixture answer'));
  const searchTurn = new WebSearchTurn();
  const finish = t.mock.fn();
  const session = new RealtimeSession(webSearchAgent, {
    transport: new OpenAIRealtimeWebRTC({ audioElement: {} as HTMLAudioElement }),
    ...realtimeOptions(getModels(), 'pushToTalk'),
    context: { searchTurn, startWebSearch: () => finish },
  });
  t.after(() => session.close());
  session.on('error', ({ error }) => assert.ok(error instanceof SyntaxError));
  searchTurn.bind(session, false);
  const connecting = session.connect({ apiKey: 'ek_fixture' });
  await channel.firstUpdate.promise;
  channel.receive({ type: 'session.updated', session: channel.sent[0].session });
  await connecting;
  fetch.mock.resetCalls();
  const malformed = (id: string) =>
    channel.receive({
      type: 'response.output_item.done',
      response_id: id,
      item: {
        type: 'function_call',
        name: 'searchWeb',
        status: 'completed',
        id: `item-${id}`,
        call_id: id,
        arguments: '{"query":',
      },
    });
  for (const status of ['cancelled', 'completed']) {
    const response = { id: status, ...searchTurn.request() };
    channel.receive({ type: 'response.created', response });
    malformed('stale');
    malformed(status);
    await nextTick();
    assert.equal(finish.mock.callCount(), 0);
    channel.receive({ type: 'response.done', response: { ...response, status, output: [] } });
    await nextTick();
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(finish.mock.callCount(), 1);
  assert.equal(finish.mock.calls[0].arguments[0], 'Invalid search query');
  const outputs = channel.sent.filter((e) => e.item?.type === 'function_call_output');
  assert.equal(outputs.length, 1);
  assert.equal(outputs[0].item.call_id, 'completed');
  assert.match(outputs[0].item.output, /do not guess or retry/i);
  assert.deepEqual(
    channel.sent.filter((e) => e.type === 'response.create').map((e) => e.response),
    [{ tool_choice: 'none', metadata: { search_reply_to: 'completed' } }],
  );
});

test('insecure pages explain microphone access before requesting a session', async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: false });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'isSecureContext', previous);
    else Reflect.deleteProperty(globalThis, 'isSecureContext');
  });

  const models = getModels();
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ value: 'ek_fixture', models }),
  );
  await assert.rejects(
    fetchEphemeralKey(models),
    (error) => error instanceof SessionSetupError && /HTTPS.*localhost/.test(error.message),
  );
  assert.equal(request.mock.callCount(), 0);

  Object.defineProperty(globalThis, 'isSecureContext', { value: true });
  assert.equal(await fetchEphemeralKey(models), 'ek_fixture');
  assert.equal(request.mock.callCount(), 1);
});

test('each retail agent exposes one transfer tool per other agent', async () => {
  for (const source of customerServiceRetailScenario) {
    const { tools } = await RealtimeSession.computeInitialSessionConfig(source);
    for (const target of customerServiceRetailScenario) {
      const name = `transfer_to_${target.name}`;
      const count = tools?.filter((tool) => tool.type === 'function' && tool.name === name).length;
      assert.equal(count, source === target ? 0 : 1, `${source.name} → ${target.name}`);
    }
  }
});

test('retail prompt transitions refer to existing states or SDK handoffs', async () => {
  const [authentication] = customerServiceRetailScenario;
  const { instructions, tools } = await RealtimeSession.computeInitialSessionConfig(authentication);
  assert.ok(instructions && tools);
  const states: { id: string; transitions: { next_step: string }[] }[] = JSON.parse(
    instructions.split('# Conversation States')[1],
  );
  const handoffs = tools.flatMap((tool) =>
    tool.type === 'function' && tool.name.startsWith('transfer_to_') ? [tool.name] : [],
  );
  const targets = new Set([...states.map((state) => state.id), ...handoffs]);
  for (const { id, transitions } of states) {
    for (const { next_step } of transitions) {
      assert.ok(targets.has(next_step), `Unknown transition from ${id} to ${next_step}`);
    }
  }
  // Human escalation is available in every state, outside the normal sequence.
  assert.deepEqual(new Set(instructions.match(/\btransfer_to_\w+/g)), new Set(handoffs));
});

test('rejects unsuccessful or malformed token responses before dialing', async (t) => {
  const models = getModels();
  const responses = [
    new Response(null, { status: 502 }),
    Response.json({ value: 'wrong-key-type', models }),
    Response.json({ value: 'ek_fixture', models: { ...models, supervisor: 'changed' } }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await assert.rejects(fetchEphemeralKey(models), /Could not create/);
  await assert.rejects(fetchEphemeralKey(models), /Missing Realtime/);
  await assert.rejects(fetchEphemeralKey(models), /Reload/);
});

for (const [label, body] of [
  ['an empty body', ''],
  ['HTML', '<html>Proxy error</html>'],
  ['JSON null', 'null'],
]) {
  test(`reports a missing secret for HTTP 200 with ${label}`, async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(body));
    await assert.rejects(
      fetchEphemeralKey(getModels()),
      (error) =>
        error instanceof SessionSetupError && error.message === 'Missing Realtime client secret.',
    );
  });
}

test('session mint rejects cross-origin and unverifiable POSTs before contacting OpenAI', async (t) => {
  const upstream = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 403 }),
  );
  const rejected: HeadersInit[] = [
    { origin: 'https://other.example', 'content-type': 'application/x-www-form-urlencoded' },
    { origin: 'http://localhost:3001', 'sec-fetch-site': 'same-site' },
    { origin: 'https://localhost:3000' },
    {
      origin: 'http://localhost.evil.example:3000',
      'x-forwarded-host': 'localhost.evil.example:3000',
    },
    { origin: demoOrigin, host: '127.0.0.1:3000' },
    { origin: 'http://other.example@localhost:3000', host: 'other.example@localhost:3000' },
    {
      origin: 'http://other.example:3000',
      host: 'other.example:3000',
      'sec-fetch-site': 'same-origin',
    },
    { origin: demoOrigin, 'sec-fetch-site': 'cross-site' },
    { origin: 'null' },
    {},
  ];
  for (const headers of rejected) {
    const response = await postSession(headers);
    assert.equal(response.status, 403);
    assert.equal(upstream.mock.callCount(), 0);
  }
});

test('session mint withholds expired and malformed secrets and returns a fresh one', async (t) => {
  const now = 1_800_000_000;
  t.mock.method(Date, 'now', () => now * 1000);
  let expires_at: unknown;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { session } = JSON.parse(String(init.body));
    return Response.json({ value: 'ek_private', expires_at, session });
  });
  for (expires_at of [now - 1, now, undefined, null, String(now + 10), now + 0.5]) {
    const response = await postSession();
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'Invalid Realtime session' });
  }
  expires_at = now + 1;
  for (const host of ['127.0.0.1:3000', '[::1]:3000']) {
    const response = await postSession({
      origin: `http://${host}`,
      host,
      'sec-fetch-site': 'same-origin',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      value: 'ek_private',
      expires_at,
      models: getModels(),
    });
  }
});

test('server applies voice overrides and withholds secrets for mismatched sessions or access errors', async (t) => {
  process.env.OPENAI_REALTIME_MODEL = '  test-voice  ';
  process.env.OPENAI_TRANSCRIPTION_MODEL = 'test-transcription';
  t.after(() => {
    delete process.env.OPENAI_REALTIME_MODEL;
    delete process.env.OPENAI_TRANSCRIPTION_MODEL;
  });
  const settings = {
    type: 'realtime',
    model: 'test-voice',
    audio: { input: { transcription: { model: 'test-transcription' }, turn_detection: null } },
  };
  const replies = [
    { value: 'ek_fixture', session: settings },
    { value: 'ek_private', session: { ...settings, model: 'wrong' } },
    { value: 'ek_private', session: { ...settings, audio: {} } },
    {
      value: 'ek_private',
      session: {
        ...settings,
        audio: { input: { ...settings.audio.input, turn_detection: { type: 'semantic_vad' } } },
      },
    },
  ].map((reply) => Response.json({ ...reply, expires_at: Math.floor(Date.now() / 1000) + 600 }));
  replies.push(
    Response.json({ error: { code: 'model_not_found', message: 'private' } }, { status: 404 }),
  );
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.deepEqual(JSON.parse(String(init.body)).session, settings);
    return replies.shift();
  });
  const response = await postSession();
  const publicData = await response.json();
  assert.equal(publicData.value, 'ek_fixture');
  assert.equal(publicData.models.realtime, 'test-voice');
  assert.equal(publicData.models.transcription, 'test-transcription');
  assert.doesNotMatch(JSON.stringify(publicData), /test-only/);
  for (const status of [502, 502, 502, 404]) {
    const failure = await postSession();
    assert.equal(failure.status, status);
    assert.doesNotMatch(await failure.text(), /private/);
  }
});

test('Responses tasks require same-origin JSON before contacting OpenAI', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.error());
  const rejected: HeadersInit[] = [
    { ...jsonHeaders, origin: 'https://other.example' },
    { ...jsonHeaders, origin: 'http://other.example:3000', host: 'other.example:3000' },
    { ...jsonHeaders, 'sec-fetch-site': 'cross-site' },
    { 'content-type': 'application/json' },
    { origin: demoOrigin, 'content-type': 'text/plain' },
  ];
  for (const task of ['supervisor', 'returns', 'guardrail']) {
    for (const headers of rejected) {
      assert.equal((await postResponses({ task, input: 'hi' }, headers)).status, 403);
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('a configured origin replaces the local defaults and must match Host', async (t) => {
  const origin = 'https://demo.example:8443';
  process.env.DEMO_ORIGIN = origin;
  t.after(() => {
    delete process.env.DEMO_ORIGIN;
  });
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ output: [] }));
  const body = { task: 'supervisor', input: 'hi' };
  assert.equal((await postResponses(body)).status, 403);
  const headers = { origin, 'content-type': 'application/json; charset=utf-8' };
  const other = 'https://demo.example:9443';
  assert.equal((await postResponses(body, { ...headers, origin: other }, other)).status, 403);
  assert.equal(
    (await postResponses(body, { ...headers, host: 'other.example' }, origin)).status,
    403,
  );
  assert.equal((await postResponses(body, headers, origin)).status, 200);
  assert.equal(upstream.mock.callCount(), 1);
});

test('the server selects the model for each Responses task and never retries a denial with a fallback', async (t) => {
  process.env.OPENAI_SUPERVISOR_MODEL = 'test-supervisor';
  process.env.OPENAI_GUARDRAIL_MODEL = 'test-guardrail';
  process.env.OPENAI_RETURNS_MODEL = 'test-returns';
  t.after(() => {
    delete process.env.OPENAI_SUPERVISOR_MODEL;
    delete process.env.OPENAI_GUARDRAIL_MODEL;
    delete process.env.OPENAI_RETURNS_MODEL;
  });
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requested.push(body.model);
    assert.equal(body.task, undefined);
    return Response.json({ error: { message: 'private' } }, { status: 403 });
  });
  assert.equal((await postResponses({ task: 'toString' })).status, 400);
  const tools = [{ type: 'web_search' }];
  assert.equal((await postResponses({ task: 'supervisor', input: 'hi', tools })).status, 400);
  assert.equal(
    (await postResponses({ task: 'returns', input: 'hi', tools: [{ type: 'function' }] })).status,
    400,
  );
  for (const item of [
    { type: 'additional_tools', role: 'developer', tools },
    { type: 'configuration_update', tools: { add: tools } },
    { type: 'tool_search_output', tools },
    { type: 'item_reference', id: 'unrelated' },
    { role: 'user', content: [{ type: 'input_file', file_id: 'unrelated' }] },
  ]) {
    assert.equal((await postResponses({ task: 'supervisor', input: [item] })).status, 400);
  }
  for (const task of ['supervisor', 'guardrail', 'returns']) {
    const failure = await postResponses({ task, input: 'hi', model: 'browser-supplied' });
    assert.equal(failure.status, 403);
    assert.doesNotMatch(await failure.text(), /private/);
  }
  assert.deepEqual(requested, ['test-supervisor', 'test-guardrail', 'test-returns']);
});

test('guardrail classifies the transcript using a strict schema through the proxy', async (t) => {
  let schema: { required?: string[] } = {};
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') return forwardResponses(init);
    const body = JSON.parse(String(init.body));
    schema = body.text.format.schema;
    assert.equal(body.model, 'gpt-6-luna');
    const text = JSON.stringify({
      moderationCategory: 'OFF_BRAND',
      moderationRationale: 'Disparagement',
    });
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    });
  });
  const guardrail = createModerationGuardrail('Test');
  const result = await guardrail.execute({ agentOutput: 'A competitor is terrible.' });
  assert.deepEqual(schema.required, ['moderationRationale', 'moderationCategory']);
  assert.equal(result.tripwireTriggered, true);
  assert.deepEqual(result.outputInfo, {
    moderationCategory: 'OFF_BRAND',
    moderationRationale: 'Disparagement',
    testText: 'A competitor is terrible.',
  });
});

test('supervisor carries reasoning and tool outputs forward, returns gets the final decision', async (t) => {
  const requests: any[] = [];
  const call = {
    type: 'function_call',
    name: 'lookupPolicyDocument',
    call_id: 'c',
    arguments: '{"topic":"returns"}',
  };
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [] };
  const answer = (...parts: string[]) => ({
    type: 'message',
    role: 'assistant',
    content: parts.map((text) => ({ type: 'output_text', text })),
  });
  const outputs = [
    [reasoning, call],
    [
      { ...answer('Checking'), phase: 'commentary' },
      answer('Policy ', 'found'),
      { ...answer('Next steps'), phase: 'final_answer' },
    ],
    [
      { ...answer('Checking'), phase: 'commentary' },
      { ...answer('In policy.\n', 'Is Eligible: true'), phase: 'final_answer' },
      { ...answer('Return by mail.'), phase: 'final_answer' },
    ],
  ];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') return forwardResponses(init);
    assert.equal(String(url), 'https://example.invalid/v1/responses');
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ status: 'completed', output: outputs.shift() });
  });
  const context = new RunContext({ history: [] });
  const supervisor = await getNextResponseFromSupervisor.invoke(
    context,
    JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  assert.deepEqual(supervisor, { nextResponse: 'Policy found\nNext steps' });
  assert.equal(requests[0].model, 'gpt-6-luna');
  for (const tool of requests[0].tools) {
    assert.ok(!('result' in tool), 'sample data belongs only in the matching tool output');
    assert.deepEqual(tool.parameters.required, Object.keys(tool.parameters.properties));
  }
  assert.equal(requests[1].parallel_tool_calls, false);
  assert.deepEqual(requests[1].input.slice(-3, -1), [reasoning, call]);
  assert.equal(requests[1].input.at(-1).call_id, 'c');

  const eligibility = returnsAgent.tools.find(
    (tool) => tool.name === 'checkEligibilityAndPossiblyInitiateReturn',
  );
  assert.ok(eligibility?.type === 'function');
  const lookup = (name: string, output: string) => ({
    type: 'function_call',
    status: 'completed',
    name,
    output,
  });
  const retail = new RunContext({
    history: [
      lookup('lookupOrders', 'superseded order'),
      lookup('lookupOrders', 'latest order'),
      lookup('retrievePolicy', 'actual return policy'),
      lookup('authenticate_user_information', 'irrelevant details'),
      ...Array(12).fill({ type: 'message', role: 'user', content: [] }),
    ],
  });
  const decision = await eligibility.invoke(
    retail,
    JSON.stringify({
      userDesiredAction: 'Return unused board',
      question: 'Is it eligible?',
    }),
  );
  const assessment = requests[2].input[1].content;
  assert.match(assessment, /latest order/);
  assert.match(assessment, /actual return policy/);
  // Both return windows count from a date in the order.
  assert.match(assessment, /Today's date: 12\/26\/2024/);
  assert.doesNotMatch(assessment, /superseded order|irrelevant details/);
  assert.equal(requests[2].model, 'gpt-6.2-sol');
  assert.notEqual(requests[2].reasoning?.effort, 'none');
  assert.deepEqual(decision, { result: 'In policy.\nIs Eligible: true\nReturn by mail.' });
});

for (const tail of [
  { status: 'incomplete', content: [{ type: 'output_text', text: 'only if' }] },
  { status: 'completed', content: [{ type: 'refusal', refusal: 'Cannot decide' }] },
]) {
  test(`both tools reject a partial answer ending in ${tail.content[0].type} (${tail.status})`, async (t) => {
    const message = {
      type: 'message',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text: 'Eligible' }],
    };
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({
        status: 'completed',
        output: [
          { ...message, status: 'completed' },
          { ...message, ...tail },
        ],
      }),
    );
    const context = new RunContext({ history: [] });
    const eligibility = returnsAgent.tools.find(
      (tool) => tool.name === 'checkEligibilityAndPossiblyInitiateReturn',
    );
    assert.ok(eligibility?.type === 'function');
    assert.deepEqual(
      await eligibility.invoke(
        context,
        JSON.stringify({ userDesiredAction: 'Return board', question: 'Eligible?' }),
      ),
      { error: 'No eligibility decision was available.' },
    );
    assert.deepEqual(
      await getNextResponseFromSupervisor.invoke(
        context,
        JSON.stringify({ relevantContextFromLastUserMessage: 'Eligible?' }),
      ),
      { error: 'No final supervisor answer was available.' },
    );
  });
}

test('denied supervisor follow-ups and returns checks report which model needs access', async (t) => {
  const tasks: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    tasks.push(JSON.parse(String(init.body)).task);
    if (tasks.length === 1) {
      return Response.json({
        status: 'completed',
        output: [
          {
            type: 'function_call',
            name: 'lookupPolicyDocument',
            call_id: 'c',
            arguments: '{}',
          },
        ],
      });
    }
    return new Response(null, { status: tasks.length === 2 ? 403 : 404 });
  });
  const context = new RunContext({ history: [] });
  const supervisor = await getNextResponseFromSupervisor.invoke(
    context,
    JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  assert.deepEqual(supervisor, {
    error: 'Supervisor unavailable. Check project access to the configured supervisor model.',
  });
  const eligibility = returnsAgent.tools.find(
    (tool) => tool.name === 'checkEligibilityAndPossiblyInitiateReturn',
  );
  assert.ok(eligibility?.type === 'function');
  const decision = await eligibility.invoke(
    context,
    JSON.stringify({
      userDesiredAction: 'Return unused board',
      question: 'Is it eligible?',
    }),
  );
  assert.deepEqual(decision, {
    error: "Eligibility wasn't checked. Check project access to the configured returns model.",
  });
  assert.deepEqual(tasks, ['supervisor', 'supervisor', 'returns']);
});

test('ending a session stops supervisor follow-ups and late transcript updates', async (t) => {
  let active = true;
  const breadcrumb = t.mock.fn();
  const context = new RunContext({
    isSessionActive: () => active,
    addTranscriptBreadcrumb: breadcrumb,
  });
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    active = false;
    return Response.json({
      status: 'completed',
      output: [
        {
          type: 'function_call',
          name: 'lookupPolicyDocument',
          call_id: 'c',
          arguments: '{}',
        },
      ],
    });
  });
  const result = await getNextResponseFromSupervisor.invoke(
    context,
    JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  assert.deepEqual(result, { error: 'Session ended.' });
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(breadcrumb.mock.callCount(), 0);
});

test('incomplete or missing moderation results do not pass the guardrail', async (t) => {
  const guardrail = createModerationGuardrail('Test');
  const replies = [
    Response.json({
      status: 'incomplete',
      output_parsed: { moderationCategory: 'NONE', moderationRationale: 'ok' },
    }),
    Response.json({ status: 'completed', output_parsed: null }),
    new Response(null, { status: 502 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
  assert.equal((await guardrail.execute({ agentOutput: '' })).tripwireTriggered, false);
  assert.equal(replies.length, 3);
  for (let i = 0; i < 3; i++) {
    await assert.rejects(guardrail.execute({ agentOutput: 'Test' }), GuardrailUnavailable);
  }
});

test('supervisor rejects partial answers and stops after five tool round trips', async (t) => {
  const context = new RunContext({ history: [] });
  const invoke = () =>
    getNextResponseFromSupervisor.invoke(
      context,
      JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
    );
  const message = {
    type: 'message',
    content: [{ type: 'output_text', text: 'Looking into this' }],
  };
  const replies = [
    { status: 'incomplete', output: [message] },
    { status: 'completed', output: [{ ...message, phase: 'commentary' }] },
  ];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (calls === 5) assert.equal(JSON.parse(String(init.body)).tool_choice, 'none');
    return Response.json(
      replies.shift() ?? {
        status: 'completed',
        output: [
          {
            type: 'function_call',
            name: 'lookupPolicyDocument',
            call_id: String(++calls),
            arguments: '{}',
          },
        ],
      },
    );
  });
  assert.deepEqual(await invoke(), { error: 'The supervisor could not complete the request.' });
  assert.deepEqual(await invoke(), { error: 'No final supervisor answer was available.' });
  assert.deepEqual(await invoke(), { error: 'Supervisor tool limit reached.' });
  assert.equal(calls, 6);
});

test('whitespace-only audio history does not erase the inaudible placeholder', () => {
  assert.equal(extractMessageText([{ type: 'input_audio', transcript: '\n' }]), '');
  assert.equal(extractMessageText([{ type: 'output_audio', transcript: '  ' }]), '');
  assert.equal(extractMessageText([{ type: 'output_text', text: 'hello' }]), 'hello');
});

async function addressedCall(t: TestContext, classify: (init: RequestInit) => Promise<Response>) {
  const { channel } = mockBrowser(t);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') return classify(init);
    assert.equal(String(url), 'https://api.openai.com/v1/realtime/calls');
    return new Response('fixture answer');
  });
  const report = t.mock.fn();
  const waiting = t.mock.fn();
  const transport = new AddressedSpeechTransport(
    { audioElement: {} as HTMLAudioElement },
    report,
    () => session.close(),
    waiting,
  );
  const session: RealtimeSession = new RealtimeSession(greeterAgent, {
    transport,
    ...realtimeOptions(getModels(), 'addressed'),
  });
  t.after(() => session.close());
  const connecting = session.connect({ apiKey: 'ek_fixture' });
  await channel.firstUpdate.promise;
  channel.receive({ type: 'session.updated', session: channel.sent[0].session });
  await connecting;
  const commit = (id: string) => {
    channel.receive({ type: 'input_audio_buffer.committed', item_id: id });
    channel.receive({
      type: 'conversation.item.added',
      item: { id, type: 'message', role: 'user', content: [{ type: 'input_audio' }] },
    });
  };
  const transcribe = (id: string, transcript: string) =>
    channel.receive({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: id,
      transcript,
    });
  const replies = () => channel.sent.filter((e) => e.type === 'response.create');
  return { session, transport, channel, report, commit, transcribe, replies, waiting };
}

const classifyAs = (addressed: boolean) =>
  Response.json({ status: 'completed', output_parsed: { addressed } });
const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));

function finishReply(channel: LocalChannel, id: string, transcript: string, status = 'completed') {
  channel.receive({
    type: 'response.output_audio_transcript.done',
    response_id: id,
    item_id: `${id}-item`,
    transcript,
  });
  channel.receive({ type: 'response.done', response: { id, status, output: [] } });
  if (status === 'completed')
    channel.receive({ type: 'output_audio_buffer.stopped', response_id: id });
}

test('a bystander cannot interrupt or trigger a reply, a directed follow-up gets one', async (t) => {
  const inputs: unknown[] = [];
  const { session, transport, channel, commit, transcribe, replies, report } = await addressedCall(
    t,
    async (init) => {
      const speech = JSON.parse(JSON.parse(String(init.body)).input[1].content);
      inputs.push(speech);
      return classifyAs(speech.transcript === 'Yes');
    },
  );
  const detection = channel.sent[0].session.audio.input.turn_detection;
  assert.equal(detection.type, 'server_vad');
  assert.equal(detection.create_response, false);
  assert.equal(detection.interrupt_response, false);
  await session.updateAgent(haikuWriterAgent);
  assert.deepEqual(channel.sent.at(-1)?.session.audio.input.turn_detection, detection);

  channel.receive({ type: 'response.created', response: { id: 'previous' } });
  channel.receive({ type: 'input_audio_buffer.speech_started', item_id: 'other' });
  commit('other');
  transcribe('other', 'Sam, are you driving tonight?');
  await nextTick();
  assert.equal(channel.sent.at(-1)?.type, 'conversation.item.delete');
  assert.equal(channel.sent.at(-1)?.item_id, 'other');
  assert.equal(replies().length, 0);
  assert.ok(
    !channel.sent.some((e) => ['response.cancel', 'output_audio_buffer.clear'].includes(e.type)),
  );

  const question = 'Would you like a haiku?';
  finishReply(channel, 'previous', question);
  commit('reply');
  transcribe('reply', 'Yes');
  transcribe('reply', 'Yes');
  await nextTick();
  assert.deepEqual(inputs, [
    { transcript: 'Sam, are you driving tonight?', lastReply: '' },
    { transcript: 'Yes', lastReply: question },
  ]);
  assert.deepEqual(
    report.mock.calls.map((call) => call.arguments),
    [
      ['other', 'ignored'],
      ['reply', 'accepted'],
    ],
  );
  assert.equal(replies().length, 0, 'wait for deletion before using the conversation');
  const toolIds = () =>
    getToolHistory({
      history: session.history,
      isHiddenSpeech: (id: string) => transport.isHiddenSpeech(id),
    }).map((item) => item.itemId);
  assert.deepEqual(toolIds(), ['reply']);
  channel.receive({ type: 'conversation.item.deleted', item_id: 'other' });
  assert.equal(replies().length, 1);
  assert.deepEqual(
    session.history.map((item) => item.itemId),
    ['reply'],
  );
  // A delayed SDK retrieval must not reintroduce discarded speech to tools.
  channel.receive({
    type: 'conversation.item.retrieved',
    item: {
      id: 'other',
      type: 'message',
      role: 'user',
      content: [{ type: 'input_audio', transcript: 'Sam?' }],
    },
  });
  assert.deepEqual(toolIds(), ['reply']);
});

test('a new request waits for ongoing work and a stale question is excluded', async (t) => {
  const inputs: string[] = [];
  const { channel, commit, transcribe, replies } = await addressedCall(t, async (init) => {
    inputs.push(JSON.parse(JSON.parse(String(init.body)).input[1].content).lastReply);
    return classifyAs(true);
  });
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  finishReply(channel, 'previous', 'A haiku?');
  t.mock.timers.tick(31_000);
  commit('next');
  channel.receive({ type: 'response.created', response: { id: 'active' } });
  transcribe('next', 'Hey GPT, can you check my balance?');
  await nextTick();
  assert.deepEqual(inputs, ['']);
  assert.equal(replies().length, 0);
  channel.receive({ type: 'response.done', response: { id: 'active', output: [] } });
  await nextTick();
  assert.equal(replies().length, 1);
});

test('out-of-order decisions cannot expose unchecked speech to typed or tool follow-ups', async (t) => {
  const earlier = Promise.withResolvers<Response>();
  const { session, channel, commit, transcribe, replies } = await addressedCall(t, async (init) =>
    String(init.body).includes('earlier') ? earlier.promise : classifyAs(true),
  );
  commit('a');
  commit('b');
  transcribe('b', 'Hey GPT, what are my options?');
  transcribe('a', 'earlier bystander');
  session.sendMessage('Tell me more');
  session.transport.sendFunctionCallOutput(
    {
      type: 'function_call',
      id: 'item',
      callId: 'call',
      name: 'lookup',
      arguments: '{}',
      responseId: 'previous',
    },
    'result',
    true,
  );
  await nextTick();
  assert.equal(replies().length, 0);
  earlier.resolve(classifyAs(false));
  await nextTick();
  assert.equal(channel.sent.at(-1)?.item_id, 'a');
  assert.equal(replies().length, 0);
  channel.receive({ type: 'conversation.item.deleted', item_id: 'a' });
  assert.equal(replies().length, 1);
});

test('empty, failed, and unclassifiable turns are removed without a reply', async (t) => {
  const classify = t.mock.fn(async () => new Response(null, { status: 502 }));
  const { channel, commit, transcribe, replies, report } = await addressedCall(t, classify);
  commit('blank');
  transcribe('blank', '   ');
  commit('failed');
  channel.receive({
    type: 'conversation.item.input_audio_transcription.failed',
    item_id: 'failed',
  });
  commit('unavailable');
  transcribe('unavailable', 'Hello');
  await nextTick();
  assert.equal(classify.mock.callCount(), 1);
  assert.equal(report.mock.callCount(), 3);
  assert.deepEqual(
    channel.sent
      .filter((e) => e.type === 'conversation.item.delete')
      .map((e) => e.item_id)
      .sort(),
    ['blank', 'failed', 'unavailable'],
  );
  assert.equal(replies().length, 0);
});

test('disconnect cancels a pending speech check and ignores its late result', async (t) => {
  let signal: AbortSignal | null | undefined;
  const late = Promise.withResolvers<Response>();
  const { session, commit, transcribe, replies, report } = await addressedCall(t, async (init) => {
    signal = init.signal;
    return late.promise;
  });
  commit('late');
  transcribe('late', 'Hey GPT');
  await nextTick();
  session.close();
  assert.equal(signal?.aborted, true);
  late.resolve(classifyAs(true));
  await nextTick();
  assert.equal(replies().length, 0);
  assert.equal(report.mock.callCount(), 0);
});

test('a missing transcript times out and a missing deletion acknowledgement ends the call', async (t) => {
  const { channel, commit, replies } = await addressedCall(t, async () => classifyAs(true));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  commit('missing');
  t.mock.timers.tick(12_000);
  assert.equal(channel.sent.at(-1)?.type, 'conversation.item.delete');
  t.mock.timers.tick(5_000);
  assert.equal(channel.readyState, 'closed');
  assert.equal(replies().length, 0);
});

test('speech check uses the configured guardrail without tools or storage and requires a strict result', async (t) => {
  const check = () => isAddressed('Hey GPT', '', new AbortController().signal);
  const results = [
    { status: 'completed', addressed: true },
    { status: 'incomplete', addressed: true },
    { status: 'completed', addressed: 'false' },
  ];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') return forwardResponses(init);
    const request = JSON.parse(String(init.body));
    assert.equal(request.model, getModels().guardrail);
    assert.equal(request.store, false);
    assert.equal(request.tools, undefined);
    assert.equal(request.text.format.strict, true);
    assert.deepEqual(request.text.format.schema.required, ['addressed']);
    const result = results.shift();
    assert.ok(result);
    const { status, addressed } = result;
    return Response.json({
      status,
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify({ addressed }) }],
        },
      ],
    });
  });
  assert.equal(await check(), true);
  await assert.rejects(check());
  await assert.rejects(check());
});

test('aborting a speech check also aborts the upstream Responses request', async (t) => {
  const controller = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const finish = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') return forwardResponses(init);
    assert.ok(init.signal);
    started.resolve(init.signal);
    return finish.promise;
  });
  const check = isAddressed('Hey GPT', '', controller.signal);
  const upstream = await started.promise;
  assert.equal(upstream.aborted, false);
  controller.abort();
  finish.resolve(Response.json({ status: 'incomplete', output: [] }));
  await assert.rejects(check);
  assert.equal(upstream.aborted, true);
});

test('requests before response.created still wait for later bystander deletion', async (t) => {
  const { session, channel, commit, replies, transcribe } = await addressedCall(t, async () =>
    classifyAs(false),
  );
  session.sendMessage('First');
  session.sendMessage('More detail');
  assert.equal(replies().length, 1);
  channel.receive({ type: 'response.created', response: { id: 'first' } });
  commit('ambient');
  channel.receive({ type: 'response.done', response: { id: 'first', output: [] } });
  await nextTick();
  assert.equal(replies().length, 1);
  transcribe('ambient', 'Sam, help!');
  await nextTick();
  assert.equal(replies().length, 1);
  channel.receive({ type: 'conversation.item.deleted', item_id: 'ambient' });
  await nextTick();
  assert.equal(replies().length, 2);
});

test('a local WebRTC send failure ends the call instead of stalling subsequent requests', async (t) => {
  const { session, channel, replies } = await addressedCall(t, async () => classifyAs(false));
  const send = channel.send.bind(channel);
  channel.send = (data) => {
    if (JSON.parse(data).type === 'response.create')
      throw new DOMException('Send failed', 'OperationError');
    send(data);
  };
  session.on('error', () => {});
  session.sendMessage('First');
  assert.equal(replies().length, 0);
  assert.equal(channel.readyState, 'closed');
});

test('only a matching creation error releases the reserved reply', async (t) => {
  const { session, channel, replies } = await addressedCall(t, async () => classifyAs(false));
  const errors = t.mock.fn();
  session.on('error', errors);
  session.sendMessage('First');
  session.sendMessage('Second');
  const eventId = replies()[0].event_id;
  assert.ok(eventId);
  channel.receive({ type: 'error', error: { event_id: 'unrelated', message: 'response.create' } });
  await nextTick();
  assert.equal(replies().length, 1);
  channel.receive({ type: 'error', error: { event_id: eventId, message: 'response.create' } });
  await nextTick();
  assert.equal(errors.mock.callCount(), 2);
  assert.equal(replies().length, 2);
});

test('speech blocks follow-ups until commit and decision, without timing out long utterances', async (t) => {
  const { session, channel, commit, transcribe, replies, waiting } = await addressedCall(
    t,
    async () => classifyAs(true),
  );
  t.mock.timers.enable({ apis: ['setTimeout'] });
  channel.receive({ type: 'input_audio_buffer.speech_started', item_id: 'long' });
  session.sendMessage('Can you check this?');
  t.mock.timers.tick(30_000);
  channel.receive({ type: 'input_audio_buffer.speech_stopped', item_id: 'long' });
  session.sendMessage('And this too');
  assert.deepEqual(waiting.mock.calls.at(-1)?.arguments, [true]);
  assert.equal(replies().length, 0);
  commit('long');
  transcribe('long', 'Hey GPT');
  await nextTick();
  assert.deepEqual(waiting.mock.calls.at(-1)?.arguments, [false]);
  assert.equal(replies().length, 1);
  t.mock.timers.tick(15_000);
  assert.equal(channel.readyState, 'open');
});

test('clearing uncommitted input releases a typed request but a lost commit fails closed', async (t) => {
  const { session, channel, replies } = await addressedCall(t, async () => classifyAs(false));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  channel.receive({ type: 'input_audio_buffer.speech_started', item_id: 'cleared' });
  session.sendMessage('Hello');
  channel.receive({ type: 'input_audio_buffer.cleared' });
  assert.equal(replies().length, 1);
  channel.receive({ type: 'input_audio_buffer.speech_stopped', item_id: 'missing' });
  t.mock.timers.tick(5_000);
  assert.equal(channel.readyState, 'closed');
});

test('context must be available and recent when speech starts', async (t) => {
  const contexts: string[] = [];
  const { channel, commit, transcribe } = await addressedCall(t, async (init) => {
    contexts.push(JSON.parse(JSON.parse(String(init.body)).input[1].content).lastReply);
    return classifyAs(false);
  });
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  channel.receive({ type: 'input_audio_buffer.speech_started', item_id: 'early' });
  // The next two events can arrive within the same clock millisecond.
  finishReply(channel, 'question', 'A haiku?');
  commit('early');
  transcribe('early', 'Yes');
  channel.receive({ type: 'input_audio_buffer.speech_started', item_id: 'long' });
  t.mock.timers.tick(31_000);
  channel.receive({ type: 'input_audio_buffer.speech_stopped', item_id: 'long' });
  commit('long');
  transcribe('long', 'Yes, and ...');
  await nextTick();
  assert.deepEqual(contexts, ['', 'A haiku?']);
});

test('cancelled, incomplete, truncated and cleared questions cannot establish context for Yes', async (t) => {
  const contexts: string[] = [];
  const { channel, commit, transcribe } = await addressedCall(t, async (init) => {
    contexts.push(JSON.parse(JSON.parse(String(init.body)).input[1].content).lastReply);
    return classifyAs(false);
  });
  for (const status of ['cancelled', 'incomplete', 'truncated', 'cleared']) {
    channel.receive({ type: 'response.created', response: { id: status } });
    const completed = status === 'truncated' || status === 'cleared';
    finishReply(channel, status, 'A haiku?', completed ? 'completed' : status);
    if (status === 'truncated')
      channel.receive({ type: 'conversation.item.truncated', item_id: `${status}-item` });
    if (status === 'cleared')
      channel.receive({ type: 'output_audio_buffer.cleared', response_id: status });
    commit(status);
    transcribe(status, 'Yes');
  }
  await nextTick();
  assert.deepEqual(contexts, ['', '', '', '']);
});
