"use client";
import React, { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { v4 as uuidv4 } from "uuid";

import Image from "next/image";

// UI components
import Transcript from "./components/Transcript";
import Events from "./components/Events";
import BottomToolbar from "./components/BottomToolbar";

// Context providers & hooks
import { useTranscript } from "@/app/contexts/TranscriptContext";
import { useEvent } from "@/app/contexts/EventContext";
import { useRealtimeSession } from "./hooks/useRealtimeSession";
import { createModerationGuardrail } from "@/app/agentConfigs/guardrails";

// Agent configs
import { allAgentSets, defaultAgentSetKey } from "@/app/agentConfigs";
import { customerServiceRetailCompanyName } from "@/app/agentConfigs/customerServiceRetail";
import { chatSupervisorCompanyName } from "@/app/agentConfigs/chatSupervisor";

import useAudioDownload from "./hooks/useAudioDownload";
import { SessionSetupError } from "./lib/realtime";
import type { Models } from "./lib/models";

// Read after hydration. Only user actions should overwrite a saved setting.
function useSavedToggle(key: string, initial: boolean) {
  const [value, setValue] = useState<boolean>();
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Keep the server and first client render identical until storage is available.
      setValue(stored === null ? initial : stored === "true");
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

function App({ models }: { models: Models }) {
  const searchParams = useSearchParams()!;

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
  const urlCodec = searchParams.get("codec") || "opus";

  const {
    addTranscriptMessage,
    addTranscriptBreadcrumb,
  } = useTranscript();
  const { logClientEvent } = useEvent();

  const requestedScenario = searchParams.get("agentConfig");
  const agentSetKey = requestedScenario && Object.hasOwn(allAgentSets, requestedScenario)
    ? requestedScenario : defaultAgentSetKey;
  const selectedAgentConfigSet = allAgentSets[agentSetKey];
  const [selectedAgentName, setSelectedAgentName] = useState(selectedAgentConfigSet[0].name);
  const selectedAgent = selectedAgentConfigSet.find((agent) => agent.name === selectedAgentName)
    ?? selectedAgentConfigSet[0];
  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const [connectionError, setConnectionError] = useState<string>();

  const {
    status: sessionStatus,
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
      if (s === "DISCONNECTED") setIsPTTUserSpeaking(false);
    },
    onConnectionError: setConnectionError,
    onAgentHandoff: setSelectedAgentName,
  });

  const [isEventsPaneExpanded, setIsEventsPaneExpanded] = useSavedToggle("logsExpanded", true);
  const [userText, setUserText] = useState<string>("");
  const [isPTTActive, setIsPTTActive, turnModeReady] = useSavedToggle("pushToTalkUI", false);
  const [isPTTUserSpeaking, setIsPTTUserSpeaking] = useState<boolean>(false);
  const [isAudioPlaybackEnabled, setIsAudioPlaybackEnabled, playbackReady] =
    useSavedToggle("audioPlaybackEnabled", true);
  // The SDK snapshots the microphone mode at connect time.
  const preferencesReady = turnModeReady && playbackReady;

  // Initialize the recording hook.
  const { startRecording, stopRecording, downloadRecording } =
    useAudioDownload();

  const sendClientEvent = (eventObj: any, eventNameSuffix = "") => {
    try {
      sendEvent(eventObj);
      logClientEvent(eventObj, eventNameSuffix);
    } catch (err) {
      console.error('Failed to send via SDK', err);
    }
  };

  useEffect(() => {
    if (sessionStatus === "CONNECTED") {
      addTranscriptBreadcrumb(`Agent: ${selectedAgent.name}`, selectedAgent);
    }
  }, [selectedAgent, sessionStatus]);

  const connectToRealtime = async () => {
    if (!preferencesReady || sessionStatus !== "DISCONNECTED") return;
    setConnectionError(undefined);
    const companyName = agentSetKey === 'customerServiceRetail'
      ? customerServiceRetailCompanyName
      : chatSupervisorCompanyName;
    try {
      await connect({
        models,
        pushToTalk: isPTTActive,
        rootAgent: selectedAgent,
        audioElement: audioElementRef.current ?? undefined,
        outputGuardrails: [createModerationGuardrail(companyName)],
        extraContext: { addTranscriptBreadcrumb },
      });
    } catch (err) {
      setConnectionError(err instanceof SessionSetupError
        ? err.message
        : "Could not connect. Check microphone permission and project access, then try again.");
    }
  };

  const sendSimulatedUserMessage = (text: string) => {
    const id = uuidv4().slice(0, 32);
    addTranscriptMessage(id, "user", text, true);

    sendClientEvent({
      type: 'conversation.item.create',
      item: {
        id,
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text }],
      },
    });
    sendClientEvent({ type: 'response.create' }, '(simulated user text message)');
  };

  useEffect(() => {
    if (sessionStatus === "CONNECTED") sendSimulatedUserMessage('hi');
  }, [sessionStatus]);

  const handleSendTextMessage = () => {
    if (!userText.trim()) return;
    interrupt();

    try {
      sendUserText(userText.trim());
    } catch (err) {
      console.error('Failed to send via SDK', err);
    }

    setUserText("");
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
    sendClientEvent({ type: 'response.create' }, 'trigger response PTT');
  };

  const onToggleConnection = () => {
    if (sessionStatus === "CONNECTED" || sessionStatus === "CONNECTING") {
      disconnect();
    } else {
      connectToRealtime();
    }
  };

  const handleAgentChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newAgentConfig = e.target.value;
    const url = new URL(window.location.toString());
    url.searchParams.set("agentConfig", newAgentConfig);
    window.location.replace(url.toString());
  };

  const handleSelectedAgentChange = (
    e: React.ChangeEvent<HTMLSelectElement>
  ) => {
    const newAgentName = e.target.value;
    disconnect();
    setConnectionError(undefined);
    setSelectedAgentName(newAgentName);
  };

  // Because we need a new connection, refresh the page when codec changes
  const handleCodecChange = (newCodec: string) => {
    const url = new URL(window.location.toString());
    url.searchParams.set("codec", newCodec);
    window.location.replace(url.toString());
  };

  useEffect(() => {
    if (sessionStatus === "CONNECTED" && audioElementRef.current?.srcObject) {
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
    <div className="text-base flex flex-col h-screen bg-gray-100 text-gray-800 relative">
      <div className="p-5 text-lg font-semibold flex justify-between items-center">
        <div
          className="flex items-center cursor-pointer"
          onClick={() => window.location.reload()}
        >
          <div>
            <Image
              src="/openai-logomark.svg"
              alt="OpenAI Logo"
              width={20}
              height={20}
              className="mr-2"
            />
          </div>
          <div>
            Realtime API <span className="text-gray-500">Agents</span>
          </div>
        </div>
        <div className="flex items-center">
          <label className="flex items-center text-base gap-1 mr-2 font-medium">
            Scenario
          </label>
          <div className="relative inline-block">
            <select
              aria-label="Scenario"
              value={agentSetKey}
              onChange={handleAgentChange}
              className="appearance-none border border-gray-300 rounded-lg text-base px-2 py-1 pr-8 cursor-pointer font-normal focus:outline-hidden"
            >
              {Object.keys(allAgentSets).map((agentKey) => (
                <option key={agentKey} value={agentKey}>
                  {agentKey}
                </option>
              ))}
            </select>
            <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-2 text-gray-600">
              <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M5.23 7.21a.75.75 0 011.06.02L10 10.44l3.71-3.21a.75.75 0 111.04 1.08l-4.25 3.65a.75.75 0 01-1.04 0L5.21 8.27a.75.75 0 01.02-1.06z"
                  clipRule="evenodd"
                />
              </svg>
            </div>
          </div>

          {agentSetKey && (
            <div className="flex items-center ml-6">
              <label className="flex items-center text-base gap-1 mr-2 font-medium">
                Agent
              </label>
              <div className="relative inline-block">
                <select
                  aria-label="Agent"
                  value={selectedAgent.name}
                  onChange={handleSelectedAgentChange}
                  className="appearance-none border border-gray-300 rounded-lg text-base px-2 py-1 pr-8 cursor-pointer font-normal focus:outline-hidden"
                >
                  {selectedAgentConfigSet.map((agent) => (
                    <option key={agent.name} value={agent.name}>
                      {agent.name}
                    </option>
                  ))}
                </select>
                <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-2 text-gray-600">
                  <svg
                    className="h-4 w-4"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                  >
                    <path
                      fillRule="evenodd"
                      d="M5.23 7.21a.75.75 0 011.06.02L10 10.44l3.71-3.21a.75.75 0 111.04 1.08l-4.25 3.65a.75.75 0 01-1.04 0L5.21 8.27a.75.75 0 01.02-1.06z"
                      clipRule="evenodd"
                    />
                  </svg>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-1 gap-2 px-2 overflow-hidden relative">
        <Transcript
          userText={userText}
          setUserText={setUserText}
          onSendMessage={handleSendTextMessage}
          downloadRecording={downloadRecording}
          canSend={
            sessionStatus === "CONNECTED"
          }
        />

        <Events isExpanded={isEventsPaneExpanded} />
      </div>

      {/* SDK mute() controls the microphone. Mute playback on the element. */}
      <audio ref={audioElementRef} autoPlay muted={!isAudioPlaybackEnabled} hidden />
      {sessionStatus === "DISCONNECTED" && (
        <div className="px-4 pt-3 text-center text-sm">
          <p>
            Connect starts a billable greeting and records this call locally.{" "}
            <a className="underline" href="https://developers.openai.com/api/docs/pricing"
              target="_blank" rel="noreferrer">Check pricing</a>
          </p>
          <p className="text-gray-600">
            Voice {models.realtime} · Transcription {models.transcription} · Safety {models.guardrail}
            {agentSetKey === "chatSupervisor" && ` · Supervisor ${models.supervisor}`}
            {agentSetKey === "customerServiceRetail" && ` · Returns ${models.returns}`}
          </p>
        </div>
      )}
      {connectionError && <p role="alert" className="text-center text-red-700">{connectionError}</p>}
      <BottomToolbar
        preferencesReady={preferencesReady}
        sessionStatus={sessionStatus}
        onToggleConnection={onToggleConnection}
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
    </div>
  );
}

export default App;
