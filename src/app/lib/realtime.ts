import type { RealtimeMessageItem, RealtimeSession } from '@openai/agents/realtime';
import type { Models } from './models';

// Keep the client secret and the Agents SDK on the same speech-to-speech model.
export function realtimeOptions(models: Models, pushToTalk: boolean) {
  return {
    model: models.realtime,
    config: {
      audio: {
        input: {
          transcription: { model: models.transcription },
          turnDetection: turnDetection(pushToTalk),
        },
      },
    },
  };
}

export class SessionSetupError extends Error {}

export async function fetchEphemeralKey(expected: Models): Promise<string> {
  if (globalThis.isSecureContext === false) {
    throw new SessionSetupError(
      'Microphone access requires HTTPS or localhost. On another device, open the demo over HTTPS.',
    );
  }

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

function turnDetection(pushToTalk: boolean) {
  return pushToTalk
    ? null
    : {
        type: 'server_vad',
        threshold: 0.9,
        prefix_padding_ms: 300,
        silence_duration_ms: 500,
        create_response: true,
      };
}

// The SDK rebuilds its config on handoff. Keep the per-session options in sync
// with the incremental update sent over WebRTC.
export function setTurnMode(session: RealtimeSession, pushToTalk: boolean) {
  const config = session.options.config;
  if (!config || !('audio' in config) || !config.audio?.input) return;
  const turn_detection = turnDetection(pushToTalk);
  config.audio.input.turnDetection = turn_detection;
  session.mute(true);
  session.transport.sendEvent({ type: 'input_audio_buffer.clear' });
  session.transport.sendEvent({
    type: 'session.update',
    session: { type: 'realtime', audio: { input: { turn_detection } } },
  });
  if (!pushToTalk) session.mute(false);
}

export function extractMessageText(content: RealtimeMessageItem['content']) {
  return content
    .map((part) => {
      if (part.type === 'input_text' || part.type === 'output_text') return part.text;
      if (part.type === 'input_audio' || part.type === 'output_audio') return part.transcript;
      return '';
    })
    .filter((text) => text?.trim())
    .join('\n');
}
