import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';

// Proxy endpoint for the OpenAI Responses API
export async function POST(req: NextRequest) {
  const body = await req.json();

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  try {
    const request = { ...body, stream: false };
    const response = body.text?.format?.type === 'json_schema'
      ? await openai.responses.parse(request)
      : await openai.responses.create(request);
    return NextResponse.json(response);
  } catch (error) {
    if (error instanceof OpenAI.APIError && error.code === 'model_not_found') {
      return NextResponse.json({ error: error.code }, { status: error.status ?? 502 });
    }
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
