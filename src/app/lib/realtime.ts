import type { RealtimeMessageItem } from '@openai/agents/realtime';

// Keep the client secret and the Agents SDK on the same speech-to-speech model.
export const realtimeOptions = {
  model: 'gpt-realtime-2.1',
  config: { audio: { input: { transcription: { model: 'gpt-live-transcribe' } } } },
};

export async function fetchEphemeralKey(): Promise<string> {
  const response = await fetch('/api/session', { method: 'POST' });
  if (!response.ok) throw new Error('Could not create a Realtime client secret');
  const { value } = await response.json();
  if (typeof value !== 'string' || !value) throw new Error('Missing Realtime client secret');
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
