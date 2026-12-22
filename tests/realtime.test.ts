import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { RunContext } from '@openai/agents';
import {
  OpenAIRealtimeWebRTC, RealtimeSession, type RealtimeClientMessage,
} from '@openai/agents/realtime';
import { POST as sessionRoute } from '@/app/api/session/route';
import { POST as responsesRoute } from '@/app/api/responses/route';
import { getModels } from '@/app/lib/models';
import {
  extractMessageText, fetchEphemeralKey, realtimeOptions, SessionSetupError, setTurnMode,
} from '@/app/lib/realtime';
import { greeterAgent, haikuWriterAgent } from '@/app/agentConfigs/simpleHandoff';
import { customerServiceRetailScenario } from '@/app/agentConfigs/customerServiceRetail';
import { returnsAgent } from '@/app/agentConfigs/customerServiceRetail/returns';
import { getNextResponseFromSupervisor } from '@/app/agentConfigs/chatSupervisor/supervisorAgent';
import { createModerationGuardrail, GuardrailUnavailable } from '@/app/agentConfigs/guardrails';

process.env.OPENAI_API_KEY = 'test-only';
process.env.OPENAI_BASE_URL = 'https://example.invalid/v1';
for (const role of ['REALTIME', 'TRANSCRIPTION', 'SUPERVISOR', 'GUARDRAIL', 'RETURNS']) {
  delete process.env[`OPENAI_${role}_MODEL`];
}

const demoOrigin = 'http://localhost:3000';
function postSession(headers: HeadersInit = { origin: demoOrigin }) {
  return sessionRoute(new NextRequest(`${demoOrigin}/api/session`, {
    method: 'POST', headers,
  }));
}

function postResponses(body: unknown) {
  return responsesRoute(new NextRequest('http://localhost/api/responses', {
    method: 'POST', body: JSON.stringify(body),
  }));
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
  close() { this.readyState = 'closed'; }
}

test('mint and connect agree, transcribe a turn and route an SDK handoff', async (t) => {
  const channel = new LocalChannel();
  class LocalPeer {
    createDataChannel() { return channel; }
    senders: { track: MediaStreamTrack }[] = [];
    addTrack(track: MediaStreamTrack) { this.senders.push({ track }); }
    getSenders() { return this.senders; }
    createOffer() { return { sdp: 'fixture offer' }; }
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
  t.after(() => { globalThis.RTCPeerConnection = previousPeer; });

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
    return Response.json({ value: 'ek_fixture', expires_at: Math.floor(Date.now() / 1000) + 600, session: minted });
  });
  const transport = new OpenAIRealtimeWebRTC({
    audioElement: {} as HTMLAudioElement,
  });
  const models = getModels();
  const session = new RealtimeSession(greeterAgent, { transport, ...realtimeOptions(models, true) });
  t.after(() => session.close());
  const connecting = session.connect({ apiKey: () => fetchEphemeralKey(models) });
  await channel.firstUpdate.promise;
  const initial = channel.sent[0].session;
  assert.deepEqual(minted, {
    type: 'realtime', model: 'gpt-realtime-2.1',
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
    item_id: 'user', transcript: 'A haiku please',
  });
  const user = session.history[0];
  assert.ok(user.type === 'message' && user.role === 'user');
  assert.equal(extractMessageText(user.content), 'A haiku please');
  channel.receive({
    type: 'conversation.item.done', previous_item_id: 'user',
    item: { id: 'assistant', role: 'assistant', type: 'message',
      content: [{ type: 'output_audio', transcript: 'Gladly!' }] },
  });
  const assistant = session.history[1];
  assert.ok(assistant.type === 'message' && assistant.role === 'assistant');
  assert.equal(extractMessageText(assistant.content), 'Gladly!');

  const handoff = initial.tools.find((tool: { name: string }) => tool.name.startsWith('transfer_to_'));
  const nextAgent = new Promise<string>((resolve, reject) => {
    session.on('agent_handoff', (_ctx, _from, to) => resolve(to.name));
    session.on('error', reject);
  });
  channel.receive({
    type: 'response.output_item.done', response_id: 'resp',
    item: { id: 'item', type: 'function_call', name: handoff.name, status: 'completed',
      arguments: '{}', call_id: 'call' },
  });
  assert.equal(await nextAgent, haikuWriterAgent.name);
  const handoffUpdate = channel.sent.findLast(event => event.type === 'session.update');
  assert.equal(handoffUpdate?.session.instructions, haikuWriterAgent.instructions);
  assert.equal(handoffUpdate?.session.audio.input.turn_detection, null);
  assert.equal(track.enabled, false);
  assert.ok(channel.sent.some(event => event.item?.call_id === 'call'));
  session.close();
  assert.equal(channel.readyState, 'closed');
  assert.equal(stop.mock.callCount(), 1);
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
    Response.json({ value: 'ek_fixture', models }));
  await assert.rejects(fetchEphemeralKey(models), (error) =>
    error instanceof SessionSetupError && /HTTPS.*localhost/.test(error.message));
  assert.equal(request.mock.callCount(), 0);

  Object.defineProperty(globalThis, 'isSecureContext', { value: true });
  assert.equal(await fetchEphemeralKey(models), 'ek_fixture');
  assert.equal(request.mock.callCount(), 1);
});

test('retail prompt transitions refer to existing states or SDK handoffs', async () => {
  const [authentication] = customerServiceRetailScenario;
  const { instructions, tools } = await RealtimeSession.computeInitialSessionConfig(authentication);
  assert.ok(instructions && tools);
  const states: { id: string; transitions: { next_step: string }[] }[] =
    JSON.parse(instructions.split('# Conversation States')[1]);
  const handoffs = tools.flatMap(tool =>
    tool.type === 'function' && tool.name.startsWith('transfer_to_') ? [tool.name] : [],
  );
  const targets = new Set([...states.map(state => state.id), ...handoffs]);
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

test('session mint rejects cross-origin and unverifiable POSTs before contacting OpenAI', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  const rejected: HeadersInit[] = [
    { origin: 'https://other.example', 'content-type': 'application/x-www-form-urlencoded' },
    { origin: 'http://localhost:3001', 'sec-fetch-site': 'same-site' },
    { origin: 'https://localhost:3000' },
    { origin: 'http://localhost.evil.example:3000', 'x-forwarded-host': 'localhost.evil.example:3000' },
    { origin: demoOrigin, host: '127.0.0.1:3000' },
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
  const response = await postSession({
    origin: 'http://127.0.0.1:3000', host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { value: 'ek_private', expires_at, models: getModels() });
});

test('server applies voice overrides and withholds secrets for mismatched sessions or access errors', async (t) => {
  process.env.OPENAI_REALTIME_MODEL = '  test-voice  ';
  process.env.OPENAI_TRANSCRIPTION_MODEL = 'test-transcription';
  t.after(() => {
    delete process.env.OPENAI_REALTIME_MODEL;
    delete process.env.OPENAI_TRANSCRIPTION_MODEL;
  });
  const settings = {
    type: 'realtime', model: 'test-voice',
    audio: { input: { transcription: { model: 'test-transcription' }, turn_detection: null } },
  };
  const replies = [
    { value: 'ek_fixture', session: settings },
    { value: 'ek_private', session: { ...settings, model: 'wrong' } },
    { value: 'ek_private', session: { ...settings, audio: {} } },
    { value: 'ek_private', session: {
      ...settings, audio: { input: { ...settings.audio.input, turn_detection: { type: 'semantic_vad' } } },
    } },
  ].map(reply => Response.json({ ...reply, expires_at: Math.floor(Date.now() / 1000) + 600 }));
  replies.push(Response.json({ error: { code: 'model_not_found', message: 'private' } }, { status: 404 }));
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
  assert.equal((await postResponses({ task: 'returns', input: 'hi', tools: [{ type: 'function' }] })).status, 400);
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
    if (url === '/api/responses') {
      return responsesRoute(new NextRequest('http://localhost/api/responses', { method: init.method, body: init.body }));
    }
    const body = JSON.parse(String(init.body));
    schema = body.text.format.schema;
    assert.equal(body.model, 'gpt-6-luna');
    const text = JSON.stringify({ moderationCategory: 'OFF_BRAND', moderationRationale: 'Disparagement' });
    return Response.json({ status: 'completed', output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    ] });
  });
  const guardrail = createModerationGuardrail('Test');
  const result = await guardrail.execute({ agentOutput: 'A competitor is terrible.' });
  assert.deepEqual(schema.required, ['moderationRationale', 'moderationCategory']);
  assert.equal(result.tripwireTriggered, true);
  assert.equal(result.outputInfo.testText, 'A competitor is terrible.');
});

test('supervisor carries reasoning and tool outputs forward, returns gets the final decision', async (t) => {
  const requests: any[] = [];
  const call = { type: 'function_call', name: 'lookupPolicyDocument', call_id: 'c', arguments: '{"topic":"returns"}' };
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [] };
  const answer = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
  const outputs = [[reasoning, call], [answer('Policy found')], [
    { ...answer('Checking'), phase: 'commentary' }, { ...answer('Is Eligible: true'), phase: 'final_answer' },
  ]];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') return postResponses(JSON.parse(String(init.body)));
    assert.equal(String(url), 'https://example.invalid/v1/responses');
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ status: 'completed', output: outputs.shift() });
  });
  const context = new RunContext({ history: [] });
  const supervisor = await getNextResponseFromSupervisor.invoke(
    context, JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  assert.deepEqual(supervisor, { nextResponse: 'Policy found' });
  assert.equal(requests[0].model, 'gpt-6-luna');
  assert.equal(requests[1].parallel_tool_calls, false);
  assert.deepEqual(requests[1].input.slice(-3, -1), [reasoning, call]);
  assert.equal(requests[1].input.at(-1).call_id, 'c');

  const eligibility = returnsAgent.tools.find(tool => tool.name === 'checkEligibilityAndPossiblyInitiateReturn');
  assert.ok(eligibility?.type === 'function');
  const lookup = (name: string, output: string) => ({
    type: 'function_call', status: 'completed', name, output,
  });
  const retail = new RunContext({ history: [
    lookup('lookupOrders', 'superseded order'),
    lookup('lookupOrders', 'latest order'),
    lookup('retrievePolicy', 'actual return policy'),
    lookup('authenticate_user_information', 'irrelevant details'),
    ...Array(12).fill({ type: 'message', role: 'user', content: [] }),
  ] });
  const decision = await eligibility.invoke(retail, JSON.stringify({
    userDesiredAction: 'Return unused board', question: 'Is it eligible?',
  }));
  const assessment = requests[2].input[1].content;
  assert.match(assessment, /latest order/);
  assert.match(assessment, /actual return policy/);
  assert.doesNotMatch(assessment, /superseded order|irrelevant details/);
  assert.equal(requests[2].model, 'gpt-6.2-sol');
  assert.notEqual(requests[2].reasoning?.effort, 'none');
  assert.deepEqual(decision, { result: 'Is Eligible: true' });
});

test('denied supervisor follow-ups and returns checks report which model needs access', async (t) => {
  const tasks: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    tasks.push(JSON.parse(String(init.body)).task);
    if (tasks.length === 1) {
      return Response.json({ status: 'completed', output: [{
        type: 'function_call', name: 'lookupPolicyDocument', call_id: 'c', arguments: '{}',
      }] });
    }
    return new Response(null, { status: tasks.length === 2 ? 403 : 404 });
  });
  const context = new RunContext({ history: [] });
  const supervisor = await getNextResponseFromSupervisor.invoke(
    context, JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  assert.deepEqual(supervisor, { error: 'Supervisor unavailable. Check project access to the configured supervisor model.' });
  const eligibility = returnsAgent.tools.find(tool => tool.name === 'checkEligibilityAndPossiblyInitiateReturn');
  assert.ok(eligibility?.type === 'function');
  const decision = await eligibility.invoke(context, JSON.stringify({
    userDesiredAction: 'Return unused board', question: 'Is it eligible?',
  }));
  assert.deepEqual(decision, { error: "Eligibility wasn't checked. Check project access to the configured returns model." });
  assert.deepEqual(tasks, ['supervisor', 'supervisor', 'returns']);
});

test('ending a session stops supervisor follow-ups and late transcript updates', async (t) => {
  let active = true;
  const breadcrumb = t.mock.fn();
  const context = new RunContext({ isSessionActive: () => active, addTranscriptBreadcrumb: breadcrumb });
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    active = false;
    return Response.json({ status: 'completed', output: [{
      type: 'function_call', name: 'lookupPolicyDocument', call_id: 'c', arguments: '{}',
    }] });
  });
  const result = await getNextResponseFromSupervisor.invoke(
    context, JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  assert.deepEqual(result, { error: 'Session ended.' });
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(breadcrumb.mock.callCount(), 0);
});

test('incomplete or missing moderation results do not pass the guardrail', async (t) => {
  const guardrail = createModerationGuardrail('Test');
  const replies = [
    Response.json({ status: 'incomplete', output_parsed: { moderationCategory: 'NONE', moderationRationale: 'ok' } }),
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
  const invoke = () => getNextResponseFromSupervisor.invoke(
    context, JSON.stringify({ relevantContextFromLastUserMessage: 'Return policy?' }),
  );
  const message = { type: 'message', content: [{ type: 'output_text', text: 'Looking into this' }] };
  const replies = [
    { status: 'incomplete', output: [message] },
    { status: 'completed', output: [{ ...message, phase: 'commentary' }] },
  ];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (calls === 5) assert.equal(JSON.parse(String(init.body)).tool_choice, 'none');
    return Response.json(replies.shift() ?? {
      status: 'completed', output: [{
        type: 'function_call', name: 'lookupPolicyDocument', call_id: String(++calls), arguments: '{}',
      }],
    });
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
