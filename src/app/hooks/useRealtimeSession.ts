import { useCallback, useRef, useState } from 'react';
import {
  RealtimeSession,
  RealtimeAgent,
  OpenAIRealtimeWebRTC,
} from '@openai/agents/realtime';

import { applyCodecPreferences } from '../lib/codecUtils';
import { useEvent } from '../contexts/EventContext';
import { useHandleSessionHistory } from './useHandleSessionHistory';
import { SessionStatus } from '../types';
import { GuardrailModelUnavailable } from '../agentConfigs/guardrails';
import { realtimeModel, transcriptionModel } from '../models';

export interface RealtimeSessionCallbacks {
  onConnectionChange?: (status: SessionStatus) => void;
  onAgentHandoff?: (agentName: string) => void;
  onModelUnavailable?: (message: string) => void;
}

export interface ConnectOptions {
  getEphemeralKey: () => Promise<string>;
  initialAgents: RealtimeAgent[];
  audioElement?: HTMLAudioElement;
  extraContext?: Record<string, any>;
  outputGuardrails?: any[];
  pushToTalk: boolean;
}

function turnDetection(pushToTalk: boolean) {
  return pushToTalk ? null : {
    type: 'server_vad' as const,
    threshold: 0.9,
    prefix_padding_ms: 300,
    silence_duration_ms: 500,
    create_response: true,
  };
}

export function useRealtimeSession(callbacks: RealtimeSessionCallbacks = {}) {
  const sessionRef = useRef<RealtimeSession | null>(null);
  const [status, setStatus] = useState<
    SessionStatus
  >('DISCONNECTED');
  const { logClientEvent } = useEvent();

  const updateStatus = useCallback(
    (s: SessionStatus) => {
      setStatus(s);
      callbacks.onConnectionChange?.(s);
      logClientEvent({}, s);
    },
    [callbacks],
  );

  const { logServerEvent } = useEvent();

  const historyHandlers = useHandleSessionHistory().current;

  function handleTransportEvent(event: any) {
    // Handle additional server events that aren't managed by the session
    switch (event.type) {
      case "conversation.item.input_audio_transcription.completed": {
        historyHandlers.handleTranscriptionCompleted(event);
        break;
      }
      case "response.output_audio_transcript.done": {
        historyHandlers.handleTranscriptionCompleted(event);
        break;
      }
      case "response.output_audio_transcript.delta": {
        historyHandlers.handleTranscriptionDelta(event);
        break;
      }
      default: {
        logServerEvent(event);
        break;
      } 
    }
  }

  const codecParamRef = useRef<string>(
    (typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('codec') ?? 'opus')
      : 'opus')
      .toLowerCase(),
  );

  // Wrapper to pass current codec param.
  // This lets you use the codec selector in the UI to force narrow-band (8 kHz) codecs to
  // simulate how the voice agent sounds over a PSTN/SIP phone call.
  const applyCodec = useCallback(
    (pc: RTCPeerConnection) => applyCodecPreferences(pc, codecParamRef.current),
    [],
  );

  const disconnect = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close();
    updateStatus('DISCONNECTED');
  }, [updateStatus]);

  const connect = useCallback(
    async ({
      getEphemeralKey,
      initialAgents,
      audioElement,
      extraContext,
      outputGuardrails,
      pushToTalk,
    }: ConnectOptions) => {
      if (sessionRef.current) return; // already connected
      if (!realtimeModel) throw new Error('Set NEXT_PUBLIC_OPENAI_REALTIME_MODEL before connecting.');

      updateStatus('CONNECTING');

      const rootAgent = initialAgents[0];

      const session = new RealtimeSession(rootAgent, {
        transport: new OpenAIRealtimeWebRTC({
          audioElement,
          // Set preferred codec before offer creation
          changePeerConnection: async (pc: RTCPeerConnection) => {
            applyCodec(pc);
            return pc;
          },
        }),
        model: realtimeModel,
        config: {
          audio: { input: {
            transcription: { model: transcriptionModel },
            turnDetection: turnDetection(pushToTalk),
          } },
        },
        outputGuardrails: outputGuardrails ?? [],
        context: extraContext ?? {},
      });

      sessionRef.current = session;
      session.on('error', (event) => {
        if (sessionRef.current !== session) return;
        if (event.error instanceof GuardrailModelUnavailable) {
          disconnect();
          callbacks.onModelUnavailable?.(event.error.message);
          return;
        }
        logServerEvent({ type: 'error', message: 'Realtime session error.' });
      });
      session.on('agent_handoff', (_context, _from, to) => {
        if (sessionRef.current === session) callbacks.onAgentHandoff?.(to.name);
      });
      session.on('agent_tool_start', historyHandlers.handleAgentToolStart);
      session.on('agent_tool_end', historyHandlers.handleAgentToolEnd);
      session.on('history_updated', historyHandlers.handleHistoryUpdated);
      session.on('history_added', historyHandlers.handleHistoryAdded);
      session.on('guardrail_tripped', historyHandlers.handleGuardrailTripped);
      session.on('transport_event', handleTransportEvent);

      try {
        const apiKey = await getEphemeralKey();
        if (sessionRef.current !== session) return;
        await session.connect({ apiKey }).catch(() => {
          // SDK handshake errors can include raw upstream response details.
          throw new Error('Could not connect. Check microphone permission and project access to the selected models.');
        });
        if (sessionRef.current === session) updateStatus('CONNECTED');
      } catch (error) {
        if (sessionRef.current !== session) return;
        disconnect();
        throw error;
      }
    },
    [callbacks, disconnect, updateStatus],
  );

  const assertconnected = () => {
    if (!sessionRef.current) throw new Error('RealtimeSession not connected');
  };

  /* ----------------------- message helpers ------------------------- */

  const interrupt = useCallback(() => {
    sessionRef.current?.interrupt();
  }, []);
  
  const sendUserText = useCallback((text: string) => {
    assertconnected();
    sessionRef.current!.sendMessage(text);
  }, []);

  const sendEvent = useCallback((ev: any) => {
    sessionRef.current?.transport.sendEvent(ev);
  }, []);

  const mute = useCallback((m: boolean) => {
    sessionRef.current?.mute(m);
  }, []);

  const setPushToTalk = useCallback((enabled: boolean) => {
    const session = sessionRef.current;
    const config = session?.options.config;
    if (!config || !('audio' in config) || !config.audio?.input) return;
    const input = config.audio.input;
    // The SDK reapplies options.config during a handoff.
    input.turnDetection = turnDetection(enabled);
    session.transport.sendEvent({
      type: 'session.update',
      session: { type: 'realtime', audio: { input: { turn_detection: input.turnDetection } } },
    });
  }, []);

  const pushToTalkStart = useCallback(() => {
    if (!sessionRef.current) return;
    sessionRef.current.transport.sendEvent({ type: 'input_audio_buffer.clear' } as any);
  }, []);

  const pushToTalkStop = useCallback(() => {
    if (!sessionRef.current) return;
    sessionRef.current.transport.sendEvent({ type: 'input_audio_buffer.commit' } as any);
    sessionRef.current.transport.sendEvent({ type: 'response.create' } as any);
  }, []);

  return {
    status,
    connect,
    disconnect,
    sendUserText,
    sendEvent,
    mute,
    setPushToTalk,
    pushToTalkStart,
    pushToTalkStop,
    interrupt,
  } as const;
}
