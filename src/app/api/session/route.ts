import { NextResponse } from 'next/server';
import OpenAI from 'openai';
import { getModels } from '@/app/lib/models';

export async function POST(request: Request) {
  // Next.js can use the server's bind address in request.url. Keep the browser's
  // Host (including its port) when checking the origin before a billable mint.
  const { protocol, host } = new URL(request.url);
  const expectedOrigin = `${protocol}//${request.headers.get('host') ?? host}`;
  const site = request.headers.get('sec-fetch-site');
  if (request.headers.get('origin') !== expectedOrigin || (site !== null && site !== 'same-origin')) {
    return NextResponse.json({ error: 'Same-origin request required' }, { status: 403 });
  }

  const models = getModels();
  const model = models.realtime;
  try {
    const client = new OpenAI({ maxRetries: 0 });
    const { value, expires_at, session } = await client.realtime.clientSecrets.create({
      // Start in manual mode, before WebRTC can send the selected settings.
      session: {
        type: 'realtime', model,
        audio: { input: { transcription: { model: models.transcription }, turn_detection: null } },
      },
    });

    if (!Number.isSafeInteger(expires_at) || expires_at <= Date.now() / 1000 ||
        !value?.startsWith('ek_') || session?.type !== 'realtime' ||
        session.model !== model || session.audio?.input?.turn_detection !== null ||
        session.audio.input.transcription?.model !== models.transcription) {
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
