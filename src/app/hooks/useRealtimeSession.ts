import { useCallback, useRef, useState, useEffect } from 'react';
import {
  RealtimeSession,
  RealtimeAgent,
  type RealtimeOutputGuardrail,
  OpenAIRealtimeWebRTC,
} from '@openai/agents/realtime';

import { fetchEphemeralKey, realtimeOptions } from '../lib/realtime';
import type { Models } from '../lib/models';
import { GuardrailUnavailable } from '../agentConfigs/guardrails';
import { applyCodecPreferences } from '../lib/codecUtils';
import { useEvent } from '../contexts/EventContext';
import { useHandleSessionHistory } from './useHandleSessionHistory';
import { SessionStatus } from '../types';

export interface RealtimeSessionCallbacks {
  onConnectionChange?: (status: SessionStatus) => void;
  onConnectionError?: (message: string) => void;
  onAgentHandoff?: (agentName: string) => void;
}

export interface ConnectOptions {
  models: Models;
  initialAgents: RealtimeAgent[];
  audioElement?: HTMLAudioElement;
  extraContext?: Record<string, any>;
  outputGuardrails?: RealtimeOutputGuardrail[];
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

  const handleTransportEvent = useCallback((event: any) => {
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
  }, [historyHandlers, logServerEvent]);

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

  useEffect(() => () => {
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close();
  }, []);

  const connect = useCallback(
    async ({
      models,
      initialAgents,
      audioElement,
      extraContext,
      outputGuardrails,
    }: ConnectOptions) => {
      if (sessionRef.current) return; // already connected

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
        ...realtimeOptions(models),
        outputGuardrails: outputGuardrails ?? [],
        context: extraContext ?? {},
      });

      sessionRef.current = session;
      session.on('error', (event) => {
        if (sessionRef.current !== session) return;
        logServerEvent({ type: 'error', message: 'Realtime session error.' });
        if (event.error instanceof GuardrailUnavailable) {
          callbacks.onConnectionError?.(event.error.message);
          session.close();
        }
      });
      session.on('agent_handoff', (_context, _from, to) => {
        callbacks.onAgentHandoff?.(to.name);
      });
      session.on('agent_tool_start', historyHandlers.handleAgentToolStart);
      session.on('agent_tool_end', historyHandlers.handleAgentToolEnd);
      session.on('history_updated', historyHandlers.handleHistoryUpdated);
      session.on('history_added', historyHandlers.handleHistoryAdded);
      session.on('guardrail_tripped', historyHandlers.handleGuardrailTripped);
      session.on('transport_event', handleTransportEvent);

      try {
        await session.connect({ apiKey: () => fetchEphemeralKey(models) });
        if (sessionRef.current !== session) return;
        session.transport.on('connection_change', (state) => {
          if (state !== 'disconnected') return;
          if (audioElement) audioElement.srcObject = null;
          if (sessionRef.current !== session) return;
          sessionRef.current = null;
          updateStatus('DISCONNECTED');
        });
        updateStatus('CONNECTED');
      } catch (error) {
        if (sessionRef.current !== session) return;
        session.close();
        sessionRef.current = null;
        updateStatus('DISCONNECTED');
        throw error;
      }
    },
    [callbacks, updateStatus, applyCodec, logServerEvent, historyHandlers, handleTransportEvent],
  );

  const disconnect = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close();
    updateStatus('DISCONNECTED');
  }, [updateStatus]);

  const getMicrophoneTrack = useCallback(() => {
    const transport = sessionRef.current?.transport;
    if (!(transport instanceof OpenAIRealtimeWebRTC)) return;
    return transport.connectionState.peerConnection?.getSenders()
      .find((sender) => sender.track?.kind === 'audio')?.track ?? undefined;
  }, []);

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
    getMicrophoneTrack,
    sendUserText,
    sendEvent,
    pushToTalkStart,
    pushToTalkStop,
    interrupt,
  } as const;
}
