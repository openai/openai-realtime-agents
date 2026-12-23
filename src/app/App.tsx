'use client';

import Image from 'next/image';
import { useSearchParams } from 'next/navigation';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { defaultAgentSetKey, getAgentSets } from '@/app/agentConfigs';
import { chatSupervisorCompanyName } from '@/app/agentConfigs/chatSupervisor';
import { customerServiceRetailCompanyName } from '@/app/agentConfigs/customerServiceRetail';
import { createModerationGuardrail } from '@/app/agentConfigs/guardrails';
import { useEvent } from '@/app/contexts/EventContext';
import { useTranscript } from '@/app/contexts/TranscriptContext';
import BottomToolbar from './components/BottomToolbar';
import Events from './components/Events';
import Select from './components/Select';
import Transcript from './components/Transcript';
import useAudioDownload from './hooks/useAudioDownload';
import { useRealtimeSession } from './hooks/useRealtimeSession';
import type { Models } from './lib/models';
import { SessionSetupError } from './lib/realtime';

const connectionStatus = {
  DISCONNECTED: { label: 'Disconnected', dot: 'bg-neutral-400' },
  CONNECTING: { label: 'Connecting…', dot: 'bg-amber-500' },
  CONNECTED: { label: 'Connected', dot: 'bg-emerald-600' },
};

// Only the labels change. The SDK, handoffs and URLs still use the original IDs.
function displayName(id: string) {
  if (id === 'customerServiceRetail') return 'Retail support';
  const words = id.replace(/([a-z])([A-Z])/g, '$1 $2');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

// Read after hydration. Only user actions should overwrite a saved setting.
function useSavedToggle(key: string, initial: boolean) {
  const [value, setValue] = useState<boolean>();
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key);
      setValue(stored === null ? initial : stored === 'true');
    } catch {
      // If storage is blocked, keep the setting local to this page.
      setValue(initial);
    }
  }, [key, initial]);
  function save(enabled: boolean) {
    setValue(enabled);
    try {
      localStorage.setItem(key, String(enabled));
    } catch {
      // The in-memory value still applies.
    }
  }
  return [value ?? initial, save, value !== undefined] as const;
}

function App({ models, webSearchEnabled }: { models: Models; webSearchEnabled: boolean }) {
  const allAgentSets = getAgentSets(webSearchEnabled);
  const searchParams = useSearchParams();

  // ---------------------------------------------------------------------
  // Codec selector – lets you toggle between wide-band Opus (48 kHz)
  // and narrow-band PCMU/PCMA (8 kHz) to hear what the agent sounds like on
  // a traditional phone line and to validate ASR / VAD behaviour under that
  // constraint.
  //
  // We read the `?codec=` query-param and rely on the `changePeerConnection`
  // hook (configured in `useRealtimeSession`) to set the preferred codec
  // before the offer/answer negotiation.
  // ---------------------------------------------------------------------
  const urlCodec = searchParams.get('codec') || 'opus';

  const { addTranscriptMessage, addTranscriptBreadcrumb } = useTranscript();
  const { logClientEvent } = useEvent();

  const requestedScenario = searchParams.get('agentConfig');
  const agentSetKey =
    requestedScenario && Object.hasOwn(allAgentSets, requestedScenario)
      ? requestedScenario
      : defaultAgentSetKey;
  const selectedAgentConfigSet = allAgentSets[agentSetKey];
  const [selectedAgentName, setSelectedAgentName] = useState(selectedAgentConfigSet[0].name);
  const selectedAgent =
    selectedAgentConfigSet.find((agent) => agent.name === selectedAgentName) ??
    selectedAgentConfigSet[0];
  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const [connectionError, setConnectionError] = useState<string>();

  const {
    status: sessionStatus,
    waitingForQuiet,
    connect,
    disconnect,
    getMicrophoneTrack,
    setPushToTalk,
    muteMicrophone,
    sendUserText,
    sendEvent,
    interrupt,
  } = useRealtimeSession({
    onConnectionChange: (s) => {
      if (s === 'DISCONNECTED') setIsPTTUserSpeaking(false);
    },
    onConnectionError: setConnectionError,
    onAgentHandoff: setSelectedAgentName,
  });

  const [isEventsPaneExpanded, setIsEventsPaneExpanded] = useSavedToggle('logsExpanded', true);
  const [userText, setUserText] = useState<string>('');
  const [isPTTActive, setIsPTTActive, turnModeReady] = useSavedToggle('pushToTalkUI', false);
  const [onlyWhenAddressed, setOnlyWhenAddressed] = useState(false);
  const [isPTTUserSpeaking, setIsPTTUserSpeaking] = useState<boolean>(false);
  const [isAudioPlaybackEnabled, setIsAudioPlaybackEnabled, playbackReady] = useSavedToggle(
    'audioPlaybackEnabled',
    true,
  );
  // The SDK snapshots the microphone mode at connect time.
  const preferencesReady = turnModeReady && playbackReady;

  // Initialize the recording hook.
  const { startRecording, stopRecording, downloadRecording } = useAudioDownload();

  const sendClientEvent = (eventObj: any, eventNameSuffix = '') => {
    try {
      sendEvent(eventObj);
      logClientEvent(eventObj, eventNameSuffix);
    } catch (err) {
      console.error('Failed to send via SDK', err);
    }
  };

  useEffect(() => {
    if (sessionStatus === 'CONNECTED') {
      addTranscriptBreadcrumb(`Agent: ${selectedAgent.name}`, selectedAgent);
    }
  }, [selectedAgent, sessionStatus]);

  const connectToRealtime = async () => {
    if (!preferencesReady || sessionStatus !== 'DISCONNECTED') return;
    setConnectionError(undefined);
    const companyName =
      agentSetKey === 'customerServiceRetail'
        ? customerServiceRetailCompanyName
        : agentSetKey === 'webSearch'
          ? 'Web Search'
          : chatSupervisorCompanyName;
    try {
      await connect({
        models,
        mode: isPTTActive ? 'pushToTalk' : onlyWhenAddressed ? 'addressed' : 'automatic',
        rootAgent: selectedAgent,
        audioElement: audioElementRef.current ?? undefined,
        outputGuardrails: [createModerationGuardrail(companyName)],
        extraContext: { addTranscriptBreadcrumb },
      });
    } catch (err) {
      setConnectionError(
        err instanceof SessionSetupError
          ? err.message
          : 'Could not connect. Check microphone permission and project access, then try again.',
      );
    }
  };

  const sendSimulatedUserMessage = (text: string) => {
    const id = uuidv4().slice(0, 32);
    addTranscriptMessage(id, 'user', text, true);

    sendClientEvent({
      type: 'conversation.item.create',
      item: {
        id,
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
      },
    });
    const response = agentSetKey === 'webSearch' ? { tool_choice: 'none' } : undefined;
    sendClientEvent({ type: 'response.create', response }, '(simulated user text message)');
  };

  useEffect(() => {
    if (sessionStatus === 'CONNECTED' && !onlyWhenAddressed) sendSimulatedUserMessage('hi');
  }, [sessionStatus, onlyWhenAddressed]);

  const handleSendTextMessage = () => {
    if (!userText.trim()) return;
    interrupt();

    try {
      sendUserText(userText.trim());
    } catch (err) {
      console.error('Failed to send via SDK', err);
    }

    setUserText('');
  };

  const handleTalkButtonDown = () => {
    if (sessionStatus !== 'CONNECTED' || !isPTTActive) return;
    interrupt();
    sendClientEvent({ type: 'input_audio_buffer.clear' }, 'clear PTT buffer');
    muteMicrophone(false);
    setIsPTTUserSpeaking(true);
  };

  const handleTalkButtonUp = (cancelled = false) => {
    if (sessionStatus !== 'CONNECTED' || !isPTTActive) return;
    muteMicrophone(true);
    setIsPTTUserSpeaking(false);
    if (cancelled) {
      sendClientEvent({ type: 'input_audio_buffer.clear' }, 'cancel PTT');
      return;
    }
    sendClientEvent({ type: 'input_audio_buffer.commit' }, 'commit PTT');
    // Search waits for the server to accept the audio before replying.
    if (agentSetKey !== 'webSearch')
      sendClientEvent({ type: 'response.create' }, 'trigger response PTT');
  };

  const onToggleConnection = () => {
    if (sessionStatus === 'CONNECTED' || sessionStatus === 'CONNECTING') {
      disconnect();
    } else {
      connectToRealtime();
    }
  };

  const handleAgentChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const newAgentConfig = e.target.value;
    const url = new URL(window.location.toString());
    url.searchParams.set('agentConfig', newAgentConfig);
    window.location.replace(url.toString());
  };

  const handleSelectedAgentChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const newAgentName = e.target.value;
    disconnect();
    setConnectionError(undefined);
    setSelectedAgentName(newAgentName);
  };

  // Because we need a new connection, refresh the page when codec changes
  const handleCodecChange = (newCodec: string) => {
    const url = new URL(window.location.toString());
    url.searchParams.set('codec', newCodec);
    window.location.replace(url.toString());
  };

  useEffect(() => {
    if (sessionStatus === 'CONNECTED' && audioElementRef.current?.srcObject) {
      // The remote audio stream from the audio element.
      const remoteStream = audioElementRef.current.srcObject as MediaStream;
      startRecording(remoteStream, getMicrophoneTrack());
    }

    // Clean up on unmount or when sessionStatus is updated.
    return () => {
      stopRecording();
    };
  }, [sessionStatus]);

  return (
    <div className='realtime-demo flex h-dvh flex-col overflow-y-auto bg-neutral-50 text-neutral-900'>
      <header className='@container flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-neutral-200 bg-white p-3 max-sm:gap-2 max-sm:py-2 md:px-4 lg:px-6 lg:py-4 compact:py-1.5'>
        <div className='flex w-full items-center justify-between gap-4 sm:w-auto compact:w-auto'>
          <h1 className='text-lg font-semibold tracking-tight'>
            <button
              type='button'
              className='flex items-center gap-2.5 rounded-md'
              onClick={() => window.location.reload()}
            >
              <Image src='/openai-logomark.svg' alt='OpenAI' width={24} height={24} />
              <span className='sm:max-md:sr-only compact:sr-only'>Realtime API Agents</span>
            </button>
          </h1>
          <span
            role='status'
            className='flex items-center gap-1.5 text-xs text-neutral-600 @max-[21.5rem]:sr-only sm:max-lg:sr-only compact:sr-only'
          >
            <span className={`size-2 rounded-full ${connectionStatus[sessionStatus].dot}`} />
            {connectionStatus[sessionStatus].label}
          </span>
        </div>
        <div className='grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm font-medium text-neutral-600 compact:gap-x-2 @max-[18.5rem]:grid-cols-1 @min-[33rem]:flex @min-[33rem]:w-auto'>
          <label htmlFor='scenario'>Scenario</label>
          <Select
            id='scenario'
            value={agentSetKey}
            onChange={handleAgentChange}
            className='@min-[33rem]:w-52'
          >
            {Object.keys(allAgentSets).map((agentKey) => (
              <option key={agentKey} value={agentKey}>
                {displayName(agentKey)}
              </option>
            ))}
          </Select>
          <label htmlFor='agent' className='lg:ml-3 compact:ml-0'>
            Agent
          </label>
          <Select
            id='agent'
            value={selectedAgent.name}
            onChange={handleSelectedAgentChange}
            className='@min-[33rem]:w-44 @min-[33rem]:compact:w-40'
          >
            {selectedAgentConfigSet.map((agent) => (
              <option key={agent.name} value={agent.name}>
                {displayName(agent.name)}
              </option>
            ))}
          </Select>
        </div>
      </header>

      <main className='flex flex-1 flex-col gap-3 p-3 max-[24rem]:gap-2 max-[24rem]:p-2 md:flex-row md:gap-4 md:p-4 lg:px-6 lg:py-5 compact:flex-row compact:gap-2 compact:p-2'>
        <Transcript
          userText={userText}
          setUserText={setUserText}
          onSendMessage={handleSendTextMessage}
          downloadRecording={downloadRecording}
          canSend={sessionStatus === 'CONNECTED'}
        />

        {isEventsPaneExpanded && <Events />}
      </main>

      {/* SDK mute() controls the microphone. Mute playback on the element. */}
      <audio ref={audioElementRef} autoPlay muted={!isAudioPlaybackEnabled} hidden />
      <footer className='@container shrink-0 space-y-3 border-t border-neutral-200 bg-white p-3 max-[24rem]:space-y-1 max-[24rem]:py-2 md:px-4 lg:px-6 lg:py-4 compact:space-y-1 compact:py-1'>
        {connectionError && (
          <p role='alert' className='text-center text-sm text-red-700'>
            {connectionError}
          </p>
        )}
        {sessionStatus === 'DISCONNECTED' && (
          <div className='flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-center max-[24rem]:gap-y-0 compact:gap-y-0 text-xs text-neutral-600 min-[68rem]:justify-between'>
            <p id='call-notice' className='text-balance'>
              {onlyWhenAddressed
                ? 'Calls are recorded locally. Each speech check is billable.'
                : 'Connect starts a billable greeting and records this call locally.'}{' '}
              {agentSetKey === 'webSearch' &&
                'Web searches are billable. Ask public questions only. '}
              <a
                className='underline underline-offset-2 hover:text-neutral-950'
                href='https://developers.openai.com/api/docs/pricing'
                target='_blank'
                rel='noreferrer'
              >
                Check pricing
              </a>
            </p>
            <p className='flex flex-wrap justify-center gap-x-3 wrap-anywhere max-sm:grid max-sm:grid-cols-[auto_auto] max-sm:gap-x-2 max-sm:text-left compact:flex'>
              <span>Voice {models.realtime}</span>
              <span>
                <span className='max-[23rem]:sr-only'>Transcription</span>
                <span className='min-[23rem]:hidden' aria-hidden>
                  ASR
                </span>{' '}
                {models.transcription}
              </span>
              <span>Safety {models.guardrail}</span>
              {agentSetKey === 'chatSupervisor' && <span>Supervisor {models.supervisor}</span>}
              {agentSetKey === 'webSearch' && <span>Web search {models.supervisor}</span>}
              {agentSetKey === 'customerServiceRetail' && <span>Returns {models.returns}</span>}
            </p>
          </div>
        )}
        <BottomToolbar
          preferencesReady={preferencesReady}
          sessionStatus={sessionStatus}
          onToggleConnection={onToggleConnection}
          onlyWhenAddressed={onlyWhenAddressed}
          setOnlyWhenAddressed={setOnlyWhenAddressed}
          waitingForQuiet={waitingForQuiet}
          isPTTActive={isPTTActive}
          setIsPTTActive={(enabled) => {
            setPushToTalk(enabled);
            setIsPTTActive(enabled);
          }}
          isPTTUserSpeaking={isPTTUserSpeaking}
          handleTalkButtonDown={handleTalkButtonDown}
          handleTalkButtonUp={handleTalkButtonUp}
          isEventsPaneExpanded={isEventsPaneExpanded}
          setIsEventsPaneExpanded={setIsEventsPaneExpanded}
          isAudioPlaybackEnabled={isAudioPlaybackEnabled}
          setIsAudioPlaybackEnabled={setIsAudioPlaybackEnabled}
          codec={urlCodec}
          onCodecChange={handleCodecChange}
        />
      </footer>
    </div>
  );
}

export default App;
