import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunContext } from '@openai/agents';
import { isBackgroundResult, type RealtimeContextData } from '@openai/agents/realtime';
import { NextRequest } from 'next/server';
import { getAgentSets } from '@/app/agentConfigs';
import { WebSearchTurn } from '@/app/agentConfigs/webSearch';
import { POST } from '@/app/api/responses/route';
import { AudioCommits } from '@/app/lib/audioCommits';

process.env.OPENAI_API_KEY = 'test-only';
process.env.OPENAI_BASE_URL = 'https://example.invalid/v1';
delete process.env.DEMO_ORIGIN;
process.env.OPENAI_SUPERVISOR_MODEL = 'test-search-model';

const query = 'When is the next launch?';
const request = { task: 'webSearch', query };
const toolCall = {
  type: 'function_call' as const,
  name: 'searchWeb',
  arguments: JSON.stringify({ query }),
  callId: 'search',
  responseId: 'question',
};

function completedTurn() {
  const turn = new WebSearchTurn();
  const response = { id: toolCall.responseId, ...turn.request() };
  turn.onEvent({ type: 'response.created', response });
  turn.onEvent({ type: 'response.done', response: { ...response, status: 'completed' } });
  return turn;
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest('http://localhost/api/responses', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', ...headers },
    }),
  );
}

test('web search is opt-in and only accepts a short query', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.error());
  delete process.env.ENABLE_WEB_SEARCH;
  assert.equal(getAgentSets(false).webSearch, undefined);
  assert.equal((await post(request)).status, 403);
  process.env.ENABLE_WEB_SEARCH = 'true';
  assert.equal((await post(request, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal((await post(request, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post(request, { Origin: 'https://example.org' })).status, 403);
  assert.equal(
    (await post(request, { Origin: 'http://example.org', Host: 'example.org' })).status,
    403,
  );
  for (const extra of [
    { query: ' ' },
    { query: 'x'.repeat(501) },
    { query: [] },
    { tools: [{ type: 'web_search' }] },
    { input: 'history' },
    { model: 'other' },
  ]) {
    assert.equal((await post({ ...request, ...extra })).status, 400);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

const call = { type: 'web_search_call', status: 'completed', action: { type: 'search' } };
const source = { url: 'https://example.com/launch', title: 'Launch schedule' };
const citation = { type: 'url_citation', ...source, start_index: 10, end_index: 50 };
const message = (annotations: unknown[]) => ({
  type: 'message',
  status: 'completed',
  role: 'assistant',
  phase: 'final_answer',
  content: [
    {
      type: 'output_text',
      text: '**Tomorrow**. ([example.com](https://example.com/launch))',
      annotations,
    },
  ],
});

test('the Realtime function searches through Responses without sending the conversation', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const [agent] = getAgentSets(true).webSearch;
  const [tool] = agent.tools;
  assert.ok(tool.type === 'function' && tool.name === 'searchWeb');
  const wwwSource = { ...source, url: 'https://www.example.com/launch' };
  const wwwCitation = { ...citation, ...wwwSource };
  const answer = message([wwwCitation, wwwCitation, { ...citation, url: 'javascript:alert(1)' }]);
  answer.content[0].text = `**Tomorrow**. ([example.com](${wwwSource.url}))`;
  const requests: [string, Record<string, unknown>][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push([String(url), body]);
    if (url === '/api/responses') return post(body);
    return Response.json({
      status: 'completed',
      output: [{ ...message([citation]), phase: 'commentary' }, call, answer],
    });
  });
  const finish = t.mock.fn();
  const startWebSearch = t.mock.fn(() => finish);
  const history: RealtimeContextData['history'] = [
    {
      itemId: 'user',
      type: 'message',
      role: 'user',
      status: 'completed',
      content: [{ type: 'input_text', text: 'Private billing data' }],
    },
  ];
  const detached = await tool.invoke(new RunContext({ history }), toolCall.arguments, { toolCall });
  assert.ok(isBackgroundResult(detached));
  assert.deepEqual(detached.content, { cancelled: true });
  assert.equal(requests.length, 0);
  const context = new RunContext({ startWebSearch, history, searchTurn: completedTurn() });
  const result = await tool.invoke(context, toolCall.arguments, { toolCall });
  assert.ok(isBackgroundResult(result));
  assert.deepEqual(result.content, { answer: 'Tomorrow.' });
  assert.deepEqual(startWebSearch.mock.calls[0].arguments, [query, 'question']);
  assert.deepEqual(finish.mock.calls[0].arguments, ['Web sources', [wwwSource]]);
  assert.deepEqual(requests[0], ['/api/responses', request]);
  assert.equal(requests.length, 2);
  const [url, body] = requests[1];
  assert.equal(url, 'https://example.invalid/v1/responses');
  assert.equal(body.model, 'test-search-model');
  assert.equal(body.input, query);
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.equal(body.tool_choice, 'required');
  assert.equal(body.max_tool_calls, 1);
  assert.equal(body.max_output_tokens, 2048);
  assert.equal(body.store, false);
  assert.doesNotMatch(JSON.stringify(requests), /Private billing data/);
});

test('a link containing the answer keeps its label for speech', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const answer = message([citation]);
  answer.content[0].text = 'The next launch is [tomorrow](https://example.com/launch)';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      status: 'completed',
      output: [call, answer],
    }),
  );
  const response = await post(request);
  assert.deepEqual(await response.json(), {
    answer: 'The next launch is tomorrow',
    sources: [source],
  });
  answer.content[0].text =
    'New York uses UTC−5 ([UTC−4 during daylight saving time](https://example.com/launch)).';
  assert.equal(
    (await (await post(request)).json()).answer,
    'New York uses UTC−5 (UTC−4 during daylight saving time).',
  );
  answer.content[0].text = 'Tomorrow. [Launch schedule](https://example.com/launch)';
  assert.equal((await (await post(request)).json()).answer, 'Tomorrow. Launch schedule');
  answer.content[0].text = 'Tomorrow ([example.com](https://example.com/launch)).';
  assert.equal((await (await post(request)).json()).answer, 'Tomorrow.');
  answer.content[0].text = 'The price is $80. ([plus $18 shipping](https://example.com/launch))';
  assert.equal(
    (await (await post(request)).json()).answer,
    'The price is $80. (plus $18 shipping)',
  );
  answer.content[0].annotations = [
    { ...citation, url: 'https://www.seuss.com/author', title: 'Seuss' },
  ];
  answer.content[0].text = 'The author was Dr. [Seuss](https://www.seuss.com/author).';
  assert.equal((await (await post(request)).json()).answer, 'The author was Dr. Seuss.');
  answer.content[0].text = 'The author was Dr. [Seuss](https://www.seuss.com/author)';
  assert.equal((await (await post(request)).json()).answer, 'The author was Dr. Seuss');
  answer.content[0].annotations = [{ ...citation, title: '10 February schedule' }];
  answer.content[0].text = 'The launch is on Feb. [10](https://example.com/launch)';
  assert.equal((await (await post(request)).json()).answer, 'The launch is on Feb. 10');
  answer.content[0].annotations = [{ ...citation, title: 'Example · 10 February schedule' }];
  answer.content[0].text = 'The launch is on Feb. 10. [Example](https://example.com/launch)';
  assert.equal((await (await post(request)).json()).answer, 'The launch is on Feb. 10.');
});

test('removing Markdown emphasis preserves literal operators in a cited answer', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const answer = message([citation]);
  answer.content[0].text =
    'In Python, `2**3` equals **8**. ([example.com](https://example.com/launch))';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      status: 'completed',
      output: [call, answer],
    }),
  );
  assert.equal((await (await post(request)).json()).answer, 'In Python, 2**3 equals 8.');
});

test('a trailing source group matches each label to its own destination', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const news = { url: 'https://www.booking.com/news', title: 'Booking.com · News' };
  const ranking = { url: 'https://www.example.org/top_(hotels)?year=2025', title: 'Ranking' };
  const sources = [news, ranking];
  const answer = message(sources.map((entry) => ({ ...citation, ...entry })));
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'completed', output: [call, answer] }),
  );
  const check = async (text: string, expected: string) => {
    answer.content[0].text = text;
    assert.deepEqual(await (await post(request)).json(), { answer: expected, sources });
  };
  await check(`Results ([Example.org](${ranking.url}); [booking.com](${news.url})).`, 'Results.');
  await check(
    `The winner was [named yesterday](${news.url}) ([Booking.com](${ranking.url})).`,
    'The winner was named yesterday (Booking.com).',
  );
  await check(`Expedia vs. [Booking.com](${news.url})`, 'Expedia vs. Booking.com');
  await check(`See ([booking.com](${news.url})) for the list.`, 'See (booking.com) for the list.');
  await check(
    `The price is $80 ([booking.com](${news.url}), [plus $18 shipping](${ranking.url})).`,
    'The price is $80 (booking.com, plus $18 shipping).',
  );
});

test('a single word remaining after www is still part of the answer', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const url = 'https://www.news/';
  const answer = message([{ ...citation, url }]);
  answer.content[0].text = `The category is ([news](${url})).`;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'completed', output: [call, answer] }),
  );
  assert.equal((await (await post(request)).json()).answer, 'The category is (news).');
});

test('removing a citation cannot expose an answer to a second deletion', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const site = 'https://booking.com/';
  const ranking = 'https://www.example.org/ranking';
  const answer = message([site, ranking].map((url) => ({ ...citation, url })));
  answer.content[0].text = `Expedia vs. [Booking.com](${site}) ([example.org](${ranking}))`;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'completed', output: [call, answer] }),
  );
  assert.equal((await (await post(request)).json()).answer, 'Expedia vs. Booking.com');
});

test('brackets in a label and an unrelated fragment survive citation cleanup', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const answer = message([citation]);
  const fragment = `[note](${'#'.repeat(32768)}0)`;
  answer.content[0].text = `Read [the report [PDF]](${source.url}) and ${fragment}.`;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'completed', output: [call, answer] }),
  );
  const response = await post(request);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).answer, `Read the report [PDF] and ${fragment}.`);
});

test('grouped citations and URLs containing parentheses stay out of the answer', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const city = { url: 'https://example.org/city_(Spain)/overview?ref=123', title: 'Madrid' };
  const answer = message([{ ...citation, ...city }, citation]);
  answer.content[0].text = `([example.org](${city.url}), [example.com](${source.url}))`;
  answer.content.unshift({ type: 'output_text', text: 'Madrid.', annotations: [] });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      status: 'completed',
      output: [call, answer],
    }),
  );
  assert.deepEqual(await (await post(request)).json(), {
    answer: 'Madrid.',
    sources: [city, source],
  });
});

test('citation markers alone are not an answer', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const answer = message([
    citation,
    { ...citation, url: 'https://example.org/times', title: 'Timetable' },
  ]);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      status: 'completed',
      output: [call, answer],
    }),
  );
  for (const text of [
    '([Schedule](https://example.com/launch)).',
    '[example.com](https://example.com/launch)',
    '[1](https://example.com/launch)',
    '**[1](https://example.com/launch)**',
    '[[★]](https://example.com/launch)',
    '[1]() ([example.com](https://example.com/launch))',
    '[1](#0) ([example.com](https://example.com/launch))',
    '[Schedule](https://example.com/launch), [Timetable](https://example.org/times)',
  ]) {
    answer.content[0].text = text;
    assert.deepEqual(await (await post(request)).json(), { answer: null, sources: [] });
  }
});

test('a failed or incomplete search cannot become a spoken answer', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const answer = message([citation]);
  const results = [
    { status: 'completed', output: [answer] },
    { status: 'incomplete', output: [call, answer] },
    { status: 'completed', output: [{ ...call, status: 'failed' }, answer] },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(results.shift()));
  const count = results.length;
  for (let i = 0; i < count; i++) {
    const response = await post(request);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /Tomorrow/);
  }
});

test('uncited answers and unsafe links give the agent a normal no-result response', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const [tool] = getAgentSets(true).webSearch[0].tools;
  assert.ok(tool.type === 'function');
  const annotations = [[], [{ ...citation, url: 'javascript:alert(1)' }]];
  const statuses: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === '/api/responses') {
      const response = await post(JSON.parse(String(init.body)));
      statuses.push(response.status);
      return response;
    }
    const citations = annotations.shift();
    assert.ok(citations);
    return Response.json({ status: 'completed', output: [call, message(citations)] });
  });
  for (let i = 0; i < 2; i++) {
    const context = new RunContext({ history: [], searchTurn: completedTurn() });
    const result = await tool.invoke(context, toolCall.arguments, { toolCall });
    assert.match(JSON.stringify(result), /do not guess/i);
    assert.doesNotMatch(JSON.stringify(result), /Tomorrow|javascript/);
  }
  assert.deepEqual(statuses, [200, 200]);
});

test('interrupting a lookup cancels the request and suppresses a late reply', async (t) => {
  const [tool] = getAgentSets(true).webSearch[0].tools;
  assert.ok(tool.type === 'function');
  const searchTurn = new WebSearchTurn();
  searchTurn.onEvent({
    type: 'response.created',
    response: { id: 'resp', ...searchTurn.request() },
  });
  const finish = t.mock.fn();
  const context = new RunContext({
    history: [],
    searchTurn,
    startWebSearch: () => finish,
  });
  const started = Promise.withResolvers<AbortSignal>();
  const pending = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.ok(init.signal);
    started.resolve(init.signal);
    return pending.promise;
  });
  const toolCall = {
    type: 'function_call' as const,
    name: tool.name,
    arguments: JSON.stringify({ query }),
    callId: 'call',
    responseId: 'resp',
  };
  const invocation = tool.invoke(context, toolCall.arguments, { toolCall });
  searchTurn.onEvent({ type: 'response.done', response: { id: 'resp', status: 'completed' } });
  const signal = await started.promise;
  searchTurn.reset();
  assert.equal(signal.aborted, true);
  pending.resolve(Response.json({ answer: 'Delayed answer', sources: [source] }));
  assert.ok(isBackgroundResult(await invocation));
  assert.equal(finish.mock.callCount(), 1);
  assert.deepEqual(finish.mock.calls[0].arguments, ['Search cancelled']);
});

test('only the current acknowledged text message can request a search', () => {
  const turn = new WebSearchTurn();
  const rejected = turn.textMessage('First question');
  assert.equal(turn.onEvent({ type: 'error', error: { event_id: rejected.event_id } }), undefined);
  const added = (item: typeof rejected.item) =>
    turn.onEvent({ type: 'conversation.item.added', item });
  assert.equal(added(rejected.item), undefined);
  const interrupted = turn.textMessage('Second question');
  turn.reset();
  const current = turn.textMessage('Third question');
  assert.equal(added(interrupted.item), undefined);
  assert.ok(added(current.item)?.metadata.search_turn);
  assert.equal(added(current.item), undefined);
});

test('only an accepted, current push-to-talk commit can request a search', async () => {
  const turn = new WebSearchTurn();
  const audio = new AudioCommits();
  const commit = () => audio.commit(() => {});
  const accepted = { type: 'input_audio_buffer.committed', item_id: 'current' };
  assert.throws(
    () =>
      audio.commit(() => {
        throw new Error('send failed');
      }),
    /send failed/,
  );
  const event_id = commit();
  assert.equal(audio.shouldReply({ type: 'error', error: { event_id } }), false);
  commit();
  assert.equal(
    audio.shouldReply({ type: 'error', error: { code: 'input_audio_buffer_commit_empty' } }),
    false,
  );
  commit();
  audio.interrupt();
  commit();
  assert.equal(audio.shouldReply({ ...accepted, item_id: 'stale' }), false);
  const response = audio.shouldReply(accepted) ? turn.request() : undefined;
  assert.equal(audio.shouldReply(accepted), false);
  assert.ok(response?.metadata.search_turn);
  turn.onEvent({ type: 'response.created', response: { ...response, id: 'accepted' } });
  turn.onEvent({ type: 'response.done', response: { id: 'accepted', status: 'completed' } });
  assert.equal((await turn.claim('accepted')).aborted, false);
});

test('a voice commit can finish after the user types during speech', async () => {
  const turn = new WebSearchTurn();
  turn.onEvent({ type: 'input_audio_buffer.speech_started', item_id: 'speaking' });
  const typed = { id: 'typed', ...turn.request() };
  turn.onEvent({ type: 'response.created', response: typed });
  turn.onEvent({ type: 'response.done', response: { ...typed, status: 'completed' } });
  const earlier = await turn.claim(typed.id);
  turn.onEvent({ type: 'input_audio_buffer.committed', item_id: 'speaking' });
  turn.onEvent({ type: 'response.created', response: { id: 'voice' } });
  turn.onEvent({ type: 'response.done', response: { id: 'voice', status: 'completed' } });
  assert.equal(earlier.aborted, true);
  assert.equal((await turn.claim('voice')).aborted, false);
  turn.onEvent({ type: 'input_audio_buffer.speech_started', item_id: 'cleared' });
  turn.onEvent({ type: 'input_audio_buffer.cleared' });
  turn.onEvent({ type: 'input_audio_buffer.committed', item_id: 'cleared' });
  turn.onEvent({ type: 'response.created', response: { id: 'late' } });
  turn.onEvent({ type: 'response.done', response: { id: 'late', status: 'completed' } });
  assert.equal((await turn.claim('late')).aborted, true);
});

test('a greeting or guardrail correction cannot start or inherit a search', async () => {
  const searchTurn = new WebSearchTurn();
  searchTurn.onEvent({ type: 'response.created', response: { id: 'greeting' } });
  assert.ok((await searchTurn.claim('greeting')).aborted);
  const response = { id: 'question', ...searchTurn.request() };
  searchTurn.onEvent({ type: 'response.created', response });
  searchTurn.onEvent({ type: 'response.done', response: { ...response, status: 'completed' } });
  const signal = await searchTurn.claim(response.id);
  assert.equal(signal.aborted, false);
  searchTurn.onEvent({ type: 'response.created', response: { id: 'correction' } });
  assert.ok(signal.aborted);
  assert.ok((await searchTurn.claim('correction')).aborted);
});

test('a guardrail cancels its own search before the corrective reply starts', async () => {
  const searchTurn = new WebSearchTurn();
  for (const id of ['previous', 'current']) {
    const response = { id, ...searchTurn.request() };
    searchTurn.onEvent({ type: 'response.created', response });
    searchTurn.onEvent({
      type: 'response.output_item.added',
      response_id: id,
      item: { id: `${id}-message` },
    });
    searchTurn.onEvent({ type: 'response.done', response: { id, status: 'completed' } });
  }
  const signal = await searchTurn.claim('current');
  searchTurn.onGuardrail('previous-message');
  assert.equal(signal.aborted, false);
  searchTurn.onGuardrail('current-message');
  assert.ok(signal.aborted);
  assert.ok((await searchTurn.claim('current')).aborted);
});

test('an unsuccessful response only cancels its own pending search', async (t) => {
  // Older browsers lack this method even when they support WebRTC.
  t.mock.method(Promise, 'withResolvers', () => {
    throw new Error('unsupported');
  });
  const searchTurn = new WebSearchTurn();
  for (const status of ['cancelled', 'failed', 'incomplete']) {
    searchTurn.onEvent({
      type: 'response.created',
      response: { id: 'current', ...searchTurn.request() },
    });
    const pending = searchTurn.claim('current');
    searchTurn.onEvent({ type: 'response.done', response: { id: 'old', status } });
    searchTurn.onEvent({ type: 'response.done', response: { id: 'current', status } });
    assert.equal((await pending).aborted, true);
    assert.equal((await searchTurn.claim('current')).aborted, true);
  }
});

test('denied access is surfaced without leaking provider errors or retrying', async (t) => {
  process.env.ENABLE_WEB_SEARCH = 'true';
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { message: 'private details' } }, { status: 403 }),
  );
  const response = await post(request);
  assert.equal(response.status, 403);
  assert.doesNotMatch(await response.text(), /private details/);
  assert.equal(fetch.mock.callCount(), 1);
});
