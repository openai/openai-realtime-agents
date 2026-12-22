import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { getModels } from '@/app/lib/models';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const task: unknown = body?.task;
  if (task !== 'supervisor' && task !== 'returns' && task !== 'guardrail') {
    return NextResponse.json({ error: 'Unknown Responses task' }, { status: 400 });
  }

  try {
    // The server chooses the model for each task. Forward only the fields this demo uses.
    const { input, text, tools, tool_choice, parallel_tool_calls } = body;
    const request = { model: getModels()[task], input, text, tools, tool_choice, parallel_tool_calls };
    const openai = new OpenAI();
    const response = text?.format?.type === 'json_schema'
      ? await openai.responses.parse(request)
      : await openai.responses.create(request);
    return NextResponse.json(response);
  } catch (error) {
    const status = error instanceof OpenAI.APIError ? error.status : undefined;
    return NextResponse.json({ error: 'Responses request failed' }, { status: status ?? 502 });
  }
}
