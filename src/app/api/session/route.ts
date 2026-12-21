import { NextResponse } from 'next/server';
import OpenAI from 'openai';
import { realtimeOptions } from '@/app/lib/realtime';

export async function POST() {
  try {
    const client = new OpenAI();
    const { value, expires_at } = await client.realtime.clientSecrets.create({
      session: {
        type: 'realtime',
        model: realtimeOptions.model,
        audio: realtimeOptions.config.audio,
      },
    });

    return NextResponse.json(
      { value, expires_at },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json(
      { error: 'Could not create a Realtime client secret' },
      { status: 502 },
    );
  }
}
