import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { RunContext } from '@openai/agents';
import {
  OpenAIRealtimeWebRTC, RealtimeSession, type RealtimeClientMessage,
} from '@openai/agents/realtime';
import { POST as sessionRoute } from '@/app/api/session/route';
import { POST as responsesRoute } from '@/app/api/responses/route';
import { extractMessageText, fetchEphemeralKey, realtimeOptions, turnDetectionUpdate } from '@/app/lib/realtime';
import { greeterAgent, haikuWriterAgent } from '@/app/agentConfigs/simpleHandoff';
import { returnsAgent } from '@/app/agentConfigs/customerServiceRetail/returns';
import { getNextResponseFromSupervisor } from '@/app/agentConfigs/chatSupervisor/supervisorAgent';
import { createModerationGuardrail, GuardrailUnavailable } from '@/app/agentConfigs/guardrails';

process.env.OPENAI_API_KEY = 'test-only';
process.env.OPENAI_BASE_URL = 'https://example.invalid/v1';

// Simulate the browser peer, keeping the SDK's SDP exchange, serializer and event parser.
class LocalChannel extends EventTarget {
  sent: RealtimeClientMessage[] = [];
  readyState = 'open';

  send(data: string) {
    const event = JSON.parse(data);
    this.sent.push(event);
    if (event.type === 'session.update') {
      this.receive({ type: 'session.updated', session: event.session });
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
    addTrack() {}
    createOffer() { return { sdp: 'fixture offer' }; }
    setLocalDescription() {}
    setRemoteDescription(answer: RTCSessionDescriptionInit) {
      assert.equal(answer.sdp, 'fixture answer');
      channel.dispatchEvent(new Event('open'));
    }
    close() {}
  }
  const stop = t.mock.fn();
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getAudioTracks: () => [{ kind: 'audio', stop }] }) },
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
      const response = await sessionRoute();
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
    return Response.json({ value: 'ek_fixture', expires_at: 123 });
  });
  const transport = new OpenAIRealtimeWebRTC({
    audioElement: {} as HTMLAudioElement,
  });
  const session = new RealtimeSession(greeterAgent, { transport, ...realtimeOptions });
  t.after(() => session.close());
  await session.connect({ apiKey: fetchEphemeralKey });
  const initial = channel.sent[0].session;
  assert.deepEqual(minted, {
    type: 'realtime', model: 'gpt-realtime-2.1',
    audio: { input: { transcription: { model: 'gpt-live-transcribe' } } },
  });
  assert.equal(initial.model, minted.model);
  assert.deepEqual(initial.audio.input.transcription, minted.audio.input.transcription);
  assert.equal(initial.audio.output.voice, 'sage');
  assert.equal(turnDetectionUpdate(false).session.audio.input.turn_detection?.type, 'server_vad');
  assert.equal(turnDetectionUpdate(true).session.audio.input.turn_detection, null);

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
  assert.ok(channel.sent.some(event => event.item?.call_id === 'call'));
  session.close();
  assert.equal(channel.readyState, 'closed');
  assert.equal(stop.mock.callCount(), 1);
});

test('rejects unsuccessful or malformed token responses before dialing', async (t) => {
  const responses = [new Response(null, { status: 502 }), Response.json({})];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await assert.rejects(fetchEphemeralKey, /Could not create/);
  await assert.rejects(fetchEphemeralKey, /Missing Realtime/);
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
    assert.equal(url, '/api/responses');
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
  const decision = await eligibility.invoke(context, JSON.stringify({
    userDesiredAction: 'Return unused board', question: 'Is it eligible?',
  }));
  assert.equal(requests[2].model, 'gpt-6.2-sol');
  assert.notEqual(requests[2].reasoning?.effort, 'none');
  assert.deepEqual(decision, { result: 'Is Eligible: true' });
});

test('incomplete or missing moderation results do not pass the guardrail', async (t) => {
  const guardrail = createModerationGuardrail('Test');
  const replies = [
    Response.json({ status: 'incomplete', output_parsed: { moderationCategory: 'NONE', moderationRationale: 'ok' } }),
    Response.json({ status: 'completed', output_parsed: null }),
    new Response(null, { status: 502 }),
  ];
  t.mock.method(globalThis, 'fetch', async () => replies.shift());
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
  t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift() ?? {
    status: 'completed', output: [{
      type: 'function_call', name: 'lookupPolicyDocument', call_id: String(++calls), arguments: '{}',
    }],
  }));
  assert.deepEqual(await invoke(), { error: 'The supervisor could not complete the request.' });
  assert.deepEqual(await invoke(), { error: 'No final supervisor answer was available.' });
  assert.deepEqual(await invoke(), { error: 'Supervisor tool limit reached.' });
  assert.equal(calls, 6);
});
