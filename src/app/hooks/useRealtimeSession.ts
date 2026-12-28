import {
  OpenAIRealtimeWebRTC,
  type RealtimeAgent,
  type RealtimeOutputGuardrail,
  RealtimeSession,
} from '@openai/agents/realtime';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GuardrailUnavailable } from '../agentConfigs/guardrails';
import { WebSearchTurn, webSearchAgent } from '../agentConfigs/webSearch';
import { useEvent } from '../contexts/EventContext';
import { AddressedSpeechTransport } from '../lib/addressedSpeech';
import { AudioCommits } from '../lib/audioCommits';
import { applyCodecPreferences } from '../lib/codecUtils';
import type { Models } from '../lib/models';
import { fetchEphemeralKey, realtimeOptions, setTurnMode, type VoiceMode } from '../lib/realtime';
import type { SessionStatus } from '../types';
import { useHandleSessionHistory } from './useHandleSessionHistory';

export interface RealtimeSessionCallbacks {
  onConnectionChange?: (status: SessionStatus) => void;
  onConnectionError?: (message: string) => void;
  onAgentHandoff?: (agentName: string) => void;
}

export interface ConnectOptions {
  models: Models;
  mode: VoiceMode;
  rootAgent: RealtimeAgent;
  audioElement?: HTMLAudioElement;
  extraContext?: Record<string, any>;
  outputGuardrails?: RealtimeOutputGuardrail[];
}

export function useRealtimeSession(callbacks: RealtimeSessionCallbacks = {}) {
  const sessionRef = useRef<RealtimeSession | null>(null);
  const audioCommits = useRef<AudioCommits | null>(null);
  const [waitingForQuiet, setWaitingForQuiet] = useState(false);
  const [searchTurn] = useState(() => new WebSearchTurn());
  const [status, setStatus] = useState<SessionStatus>('DISCONNECTED');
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

  const handleTransportEvent = useCallback(
    (event: any) => {
      // Handle additional server events that aren't managed by the session
      switch (event.type) {
        case 'conversation.item.input_audio_transcription.failed':
        case 'conversation.item.input_audio_transcription.completed':
        case 'response.output_audio_transcript.done': {
          historyHandlers.handleTranscriptionCompleted(event);
          break;
        }
        case 'response.output_audio_transcript.delta': {
          historyHandlers.handleTranscriptionDelta(event);
          break;
        }
        default: {
          logServerEvent(event);
          break;
        }
      }
    },
    [historyHandlers, logServerEvent],
  );

  const codecParamRef = useRef<string>(
    (typeof window !== 'undefined'
      ? (new URLSearchParams(window.location.search).get('codec') ?? 'opus')
      : 'opus'
    ).toLowerCase(),
  );

  // Wrapper to pass current codec param.
  // This lets you use the codec selector in the UI to force narrow-band (8 kHz) codecs to
  // simulate how the voice agent sounds over a PSTN/SIP phone call.
  const applyCodec = useCallback(
    (pc: RTCPeerConnection) => applyCodecPreferences(pc, codecParamRef.current),
    [],
  );

  useEffect(
    () => () => {
      searchTurn.reset();
      const session = sessionRef.current;
      sessionRef.current = null;
      session?.close();
    },
    [searchTurn],
  );

  const connect = useCallback(
    async ({
      models,
      mode,
      rootAgent,
      audioElement,
      extraContext,
      outputGuardrails,
    }: ConnectOptions) => {
      if (sessionRef.current) return; // already connected

      const options = {
        audioElement,
        changePeerConnection: async (pc: RTCPeerConnection) => {
          applyCodec(pc);
          // The sender is attached before the SDP offer or any session update.
          if (mode === 'pushToTalk') session.mute(true);
          return pc;
        },
      };
      const transport =
        mode === 'addressed'
          ? new AddressedSpeechTransport(
              options,
              (id, decision) => {
                if (sessionRef.current !== session) return;
                historyHandlers.handleSpeechDecision(id, decision);
                if (decision === 'accepted' && rootAgent === webSearchAgent)
                  return searchTurn.request();
              },
              () => {
                if (sessionRef.current !== session) return;
                callbacks.onConnectionError?.(
                  'Lost track of a speech turn. Disconnected to avoid an unintended reply.',
                );
                session.close();
              },
              setWaitingForQuiet,
            )
          : new OpenAIRealtimeWebRTC(options);
      const isHiddenSpeech = (id: string) =>
        transport instanceof AddressedSpeechTransport && transport.isHiddenSpeech(id);
      const session: RealtimeSession = new RealtimeSession(rootAgent, {
        transport,
        ...realtimeOptions(models, mode),
        outputGuardrails: outputGuardrails ?? [],
        context: {
          ...extraContext,
          isHiddenSpeech,
          startWebSearch: historyHandlers.startWebSearch,
          searchTurn,
          isSessionActive: (): boolean => sessionRef.current === session,
        },
      });

      updateStatus('CONNECTING');
      sessionRef.current = session;
      audioCommits.current = new AudioCommits();
      if (rootAgent === webSearchAgent) searchTurn.bind(session, mode === 'addressed');
      session.on('error', (event) => {
        if (sessionRef.current !== session) return;
        logServerEvent({ type: 'error', message: 'Realtime session error.' });
        if (event.error instanceof GuardrailUnavailable) {
          callbacks.onConnectionError?.(event.error.message);
          session.close();
        }
      });
      session.on('agent_handoff', (_context, _from, to) => {
        if (sessionRef.current === session) callbacks.onAgentHandoff?.(to.name);
      });
      session.on('agent_tool_start', historyHandlers.handleAgentToolStart);
      session.on('agent_tool_end', historyHandlers.handleAgentToolEnd);
      session.on('history_updated', historyHandlers.handleHistoryUpdated);
      session.on('history_added', (item) => {
        historyHandlers.handleHistoryAdded(item, isHiddenSpeech(item.itemId));
      });
      session.on('guardrail_tripped', (context, agent, error, details) => {
        if (sessionRef.current !== session) return;
        searchTurn.onGuardrail(details.itemId);
        historyHandlers.handleGuardrailTripped(context, agent, error, details);
      });
      session.on('transport_event', (event) => {
        if (sessionRef.current !== session) return;
        if (audioCommits.current?.shouldReply(event)) {
          const response = rootAgent === webSearchAgent ? searchTurn.request() : undefined;
          session.transport.requestResponse?.(response);
        }
        if (
          rootAgent === webSearchAgent &&
          event.type === 'response.done' &&
          event.response.status === 'completed'
        ) {
          const searchId = event.response.metadata?.search_reply_to;
          const reply = event.response.output?.findLast(
            (item: { type: string }) => item.type === 'message',
          );
          if (searchId && reply?.id) historyHandlers.citeTranscriptMessage(searchId, reply.id);
        }
        handleTransportEvent(event);
      });

      let connected = false;
      session.transport.on('connection_change', (state) => {
        if (state !== 'disconnected') return;
        if (audioElement) audioElement.srcObject = null;
        // Setup errors are surfaced by connect() below.
        if (!connected || sessionRef.current !== session) return;
        searchTurn.reset();
        sessionRef.current = null;
        session.close();
        updateStatus('DISCONNECTED');
      });
      try {
        await session.connect({ apiKey: () => fetchEphemeralKey(models) });
        if (sessionRef.current !== session) return;
        connected = true;
        updateStatus('CONNECTED');
      } catch (error) {
        if (sessionRef.current !== session) return;
        sessionRef.current = null;
        session.close();
        if (audioElement) audioElement.srcObject = null;
        updateStatus('DISCONNECTED');
        throw error;
      }
    },
    [
      callbacks,
      searchTurn,
      updateStatus,
      applyCodec,
      logServerEvent,
      historyHandlers,
      handleTransportEvent,
    ],
  );

  const disconnect = useCallback(() => {
    searchTurn.reset();
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close();
    updateStatus('DISCONNECTED');
  }, [searchTurn, updateStatus]);

  const getMicrophoneTrack = useCallback(() => {
    const transport = sessionRef.current?.transport;
    if (!(transport instanceof OpenAIRealtimeWebRTC)) return;
    return (
      transport.connectionState.peerConnection
        ?.getSenders()
        .find((sender) => sender.track?.kind === 'audio')?.track ?? undefined
    );
  }, []);

  /* ----------------------- message helpers ------------------------- */

  const interrupt = useCallback(() => {
    searchTurn.reset();
    audioCommits.current?.interrupt();
    sessionRef.current?.interrupt();
  }, [searchTurn]);

  const sendUserText = useCallback(
    (text: string) => {
      const session = sessionRef.current;
      if (!session) throw new Error('RealtimeSession not connected');
      if (session.currentAgent === webSearchAgent && session.transport.requestResponse) {
        session.transport.sendEvent(searchTurn.textMessage(text));
      } else {
        session.sendMessage(text);
      }
    },
    [searchTurn],
  );

  const sendEvent = useCallback(
    (ev: any) => {
      const session = sessionRef.current;
      if (ev.type === 'input_audio_buffer.commit' && session) {
        searchTurn.reset();
        audioCommits.current?.commit((event_id) =>
          session.transport.sendEvent({ ...ev, event_id }),
        );
      } else {
        session?.transport.sendEvent(ev);
      }
    },
    [searchTurn],
  );

  const setPushToTalk = useCallback((enabled: boolean) => {
    if (sessionRef.current) setTurnMode(sessionRef.current, enabled);
  }, []);

  const muteMicrophone = useCallback((muted: boolean) => {
    sessionRef.current?.mute(muted);
  }, []);

  return {
    status,
    waitingForQuiet,
    connect,
    disconnect,
    getMicrophoneTrack,
    sendUserText,
    sendEvent,
    setPushToTalk,
    muteMicrophone,
    interrupt,
  } as const;
}
