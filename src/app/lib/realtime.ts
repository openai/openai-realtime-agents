import type {
  RealtimeContextData,
  RealtimeMessageItem,
  RealtimeSession,
} from '@openai/agents/realtime';
import type { Models } from './models';

export type VoiceMode = 'automatic' | 'addressed' | 'pushToTalk';

// Tools for an earlier request can start while a new speaker is being checked.
export function getToolHistory(context: unknown) {
  const { history = [], isHiddenSpeech } = (context ?? {}) as RealtimeContextData<{
    isHiddenSpeech?: (id: string) => boolean;
  }>;
  return isHiddenSpeech ? history.filter((item) => !isHiddenSpeech(item.itemId)) : history;
}

// Keep the client secret and the Agents SDK on the same speech-to-speech model.
export function realtimeOptions(models: Models, mode: VoiceMode) {
  return {
    model: models.realtime,
    config: {
      audio: {
        input: {
          transcription: { model: models.transcription },
          turnDetection: turnDetection(mode),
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
    throw new SessionSetupError(
      'Could not create a Realtime session. Check the server API key and model access.',
    );
  }
  const body = await response.json().catch(() => null);
  const { value, models } = body ?? {};
  if (typeof value !== 'string' || !value.startsWith('ek_')) {
    throw new SessionSetupError('Missing Realtime client secret.');
  }
  if (Object.entries(expected).some(([role, model]) => models?.[role] !== model)) {
    throw new SessionSetupError(
      'The configured models changed. Reload the page before connecting.',
    );
  }
  return value;
}

export async function connectRealtime(session: RealtimeSession, models: Models) {
  // The SDK can resolve on timeout or if the peer closed during setup.
  // Don't start the greeting until Realtime confirms the agent settings.
  let confirmed = false;
  const onUpdate = () => {
    confirmed = true;
  };
  session.transport.on('session.updated', onUpdate);
  try {
    await session.connect({ apiKey: () => fetchEphemeralKey(models) });
    // Native data channels can run promise continuations between the SDK's
    // connect listener and its event listener. Let this message finish dispatching.
    if (!confirmed) await new Promise((resolve) => setTimeout(resolve, 0));
    if (!confirmed || session.transport.status !== 'connected') {
      throw new SessionSetupError(
        'Could not confirm Realtime session settings. Try connecting again.',
      );
    }
  } finally {
    session.transport.off('session.updated', onUpdate);
  }
}

function turnDetection(mode: VoiceMode) {
  return mode === 'pushToTalk'
    ? null
    : {
        type: 'server_vad',
        threshold: 0.9,
        prefix_padding_ms: 300,
        silence_duration_ms: 500,
        create_response: mode === 'automatic',
        interrupt_response: mode === 'automatic',
      };
}

// The SDK rebuilds its config on handoff. Keep the per-session options in sync
// with the incremental update sent over WebRTC.
export function setTurnMode(session: RealtimeSession, pushToTalk: boolean) {
  const config = session.options.config;
  if (!config || !('audio' in config) || !config.audio?.input) return;
  const turn_detection = turnDetection(pushToTalk ? 'pushToTalk' : 'automatic');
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
