import { type NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { getModels } from '@/app/lib/models';
import { isSameOrigin } from '../sameOrigin';
import { searchWeb } from './webSearch';

// Supervisor follow-ups replay messages, reasoning and local function calls.
// Other input types (including configuration updates) can attach hosted tools.
function isDemoItem(item: unknown) {
  if (!item || typeof item !== 'object' || 'tools' in item) return false;
  const type = 'type' in item ? item.type : 'message';
  if (type === 'message' && 'content' in item) {
    return (
      typeof item.content === 'string' ||
      (Array.isArray(item.content) &&
        item.content.every((part) => part?.type === 'output_text' || part?.type === 'refusal'))
    );
  }
  if (type === 'function_call_output') return 'output' in item && typeof item.output === 'string';
  return type === 'function_call' || type === 'reasoning';
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const task: unknown = body?.task;
  if (task === 'webSearch') {
    // Don't let another site trigger a paid search with a simple text/plain POST.
    const type = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!isSameOrigin(req) || type !== 'application/json') {
      return NextResponse.json({ error: 'Expected a same-origin JSON request.' }, { status: 403 });
    }
    return searchWeb(body, req.signal);
  }
  if (task !== 'supervisor' && task !== 'returns' && task !== 'guardrail') {
    return NextResponse.json({ error: 'Unknown Responses task' }, { status: 400 });
  }

  const { input, text, tools, tool_choice, parallel_tool_calls } = body;
  if (typeof input !== 'string' && !(Array.isArray(input) && input.every(isDemoItem))) {
    return NextResponse.json({ error: 'Unsupported input' }, { status: 400 });
  }
  if (tool_choice !== undefined && tool_choice !== 'none') {
    return NextResponse.json({ error: 'Unsupported tool choice' }, { status: 400 });
  }
  if (
    tools !== undefined &&
    (task !== 'supervisor' ||
      !Array.isArray(tools) ||
      tools.some(
        (tool: unknown) =>
          !tool || typeof tool !== 'object' || !('type' in tool) || tool.type !== 'function',
      ))
  ) {
    return NextResponse.json({ error: 'Unsupported tools' }, { status: 400 });
  }

  try {
    // The server chooses the model for each task. Forward only the fields this demo uses.
    const request = {
      model: getModels()[task],
      input,
      text,
      tools,
      tool_choice,
      parallel_tool_calls,
      ...(body.store === false && { store: false }),
    };
    const openai = new OpenAI();
    const response =
      text?.format?.type === 'json_schema'
        ? await openai.responses.parse(request, { signal: req.signal })
        : await openai.responses.create(request);
    return NextResponse.json(response);
  } catch (error) {
    const status = error instanceof OpenAI.APIError ? error.status : undefined;
    return NextResponse.json({ error: 'Responses request failed' }, { status: status ?? 502 });
  }
}
