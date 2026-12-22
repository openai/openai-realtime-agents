import { NextResponse } from 'next/server';
import OpenAI from 'openai';
import { getModels } from '@/app/lib/models';
import { realtimeOptions } from '@/app/lib/realtime';

export async function POST() {
  const models = getModels();
  const { model, config } = realtimeOptions(models);
  try {
    const client = new OpenAI({ maxRetries: 0 });
    const { value, expires_at, session } = await client.realtime.clientSecrets.create({
      session: { type: 'realtime', model, audio: config.audio },
    });

    if (!value?.startsWith('ek_') || session?.type !== 'realtime' ||
        session.model !== model || session.audio?.input?.transcription?.model !== models.transcription) {
      return NextResponse.json({ error: 'Invalid Realtime session' }, { status: 502 });
    }
    return NextResponse.json(
      { value, expires_at, models },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const status = error instanceof OpenAI.APIError ? error.status : undefined;
    return NextResponse.json(
      { error: 'Could not create a Realtime client secret' },
      { status: status ?? 502 },
    );
  }
}
