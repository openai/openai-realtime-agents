import type { RealtimeMessageItem } from '@openai/agents/realtime';
import type { Models } from './models';

// Keep the client secret and the Agents SDK on the same speech-to-speech model.
export function realtimeOptions(models: Models) {
  return {
    model: models.realtime,
    config: { audio: { input: { transcription: { model: models.transcription } } } },
  };
}

export class SessionSetupError extends Error {}

export async function fetchEphemeralKey(expected: Models): Promise<string> {
  const response = await fetch('/api/session', { method: 'POST' });
  if (!response.ok) {
    throw new SessionSetupError('Could not create a Realtime session. Check the server API key and model access.');
  }
  const { value, models } = await response.json();
  if (typeof value !== 'string' || !value.startsWith('ek_')) {
    throw new SessionSetupError('Missing Realtime client secret.');
  }
  if (Object.entries(expected).some(([role, model]) => models?.[role] !== model)) {
    throw new SessionSetupError('The configured models changed. Reload the page before connecting.');
  }
  return value;
}

export function turnDetectionUpdate(pushToTalk: boolean) {
  const turn_detection = pushToTalk
    ? null
    : {
        type: 'server_vad',
        threshold: 0.9,
        prefix_padding_ms: 300,
        silence_duration_ms: 500,
        create_response: true,
      };

  return {
    type: 'session.update',
    session: { type: 'realtime', audio: { input: { turn_detection } } },
  };
}

export function extractMessageText(content: RealtimeMessageItem['content']) {
  return content
    .map((part) => {
      if (part.type === 'input_text' || part.type === 'output_text') return part.text;
      if (part.type === 'input_audio' || part.type === 'output_audio') return part.transcript;
      return '';
    })
    .filter(Boolean)
    .join('\n');
}
