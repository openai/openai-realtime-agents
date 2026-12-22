"use client";

import Image from "next/image";
import { useSearchParams } from "next/navigation";
import React, { useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
// Agent configs
import { defaultAgentSetKey, getAgentSets } from "@/app/agentConfigs";
import { chatSupervisorCompanyName } from "@/app/agentConfigs/chatSupervisor";
import { customerServiceRetailCompanyName } from "@/app/agentConfigs/customerServiceRetail";
import { createModerationGuardrail } from "@/app/agentConfigs/guardrails";
import { useEvent } from "@/app/contexts/EventContext";
// Context providers & hooks
import { useTranscript } from "@/app/contexts/TranscriptContext";
import BottomToolbar from "./components/BottomToolbar";
import Events from "./components/Events";
// UI components
import Transcript from "./components/Transcript";
import useAudioDownload from "./hooks/useAudioDownload";
import { useRealtimeSession } from "./hooks/useRealtimeSession";
import type { Models } from "./lib/models";
import { SessionSetupError } from "./lib/realtime";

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

function App({ models, webSearchEnabled }: { models: Models; webSearchEnabled: boolean }) {
  const allAgentSets = getAgentSets(webSearchEnabled);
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

  const { addTranscriptMessage, addTranscriptBreadcrumb } = useTranscript();
  const { logClientEvent } = useEvent();

  const requestedScenario = searchParams.get("agentConfig");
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
      if (s === "DISCONNECTED") setIsPTTUserSpeaking(false);
    },
    onConnectionError: setConnectionError,
    onAgentHandoff: setSelectedAgentName,
  });

  const [isEventsPaneExpanded, setIsEventsPaneExpanded] = useSavedToggle("logsExpanded", true);
  const [userText, setUserText] = useState<string>("");
  const [isPTTActive, setIsPTTActive, turnModeReady] = useSavedToggle("pushToTalkUI", false);
  const [onlyWhenAddressed, setOnlyWhenAddressed] = useState(false);
  const [isPTTUserSpeaking, setIsPTTUserSpeaking] = useState<boolean>(false);
  const [isAudioPlaybackEnabled, setIsAudioPlaybackEnabled, playbackReady] = useSavedToggle(
    "audioPlaybackEnabled",
    true,
  );
  // The SDK snapshots the microphone mode at connect time.
  const preferencesReady = turnModeReady && playbackReady;

  // Initialize the recording hook.
  const { startRecording, stopRecording, downloadRecording } = useAudioDownload();

  const sendClientEvent = (eventObj: any, eventNameSuffix = "") => {
    try {
      sendEvent(eventObj);
      logClientEvent(eventObj, eventNameSuffix);
    } catch (err) {
      console.error("Failed to send via SDK", err);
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
    const companyName =
      agentSetKey === "customerServiceRetail"
        ? customerServiceRetailCompanyName
        : agentSetKey === "webSearch"
          ? "Web Search"
          : chatSupervisorCompanyName;
    try {
      await connect({
        models,
        mode: isPTTActive ? "pushToTalk" : onlyWhenAddressed ? "addressed" : "automatic",
        rootAgent: selectedAgent,
        audioElement: audioElementRef.current ?? undefined,
        outputGuardrails: [createModerationGuardrail(companyName)],
        extraContext: { addTranscriptBreadcrumb },
      });
    } catch (err) {
      setConnectionError(
        err instanceof SessionSetupError
          ? err.message
          : "Could not connect. Check microphone permission and project access, then try again.",
      );
    }
  };

  const sendSimulatedUserMessage = (text: string) => {
    const id = uuidv4().slice(0, 32);
    addTranscriptMessage(id, "user", text, true);

    sendClientEvent({
      type: "conversation.item.create",
      item: {
        id,
        type: "message",
        role: "user",
        content: [{ type: "input_text", text }],
      },
    });
    const response = agentSetKey === "webSearch" ? { tool_choice: "none" } : undefined;
    sendClientEvent({ type: "response.create", response }, "(simulated user text message)");
  };

  useEffect(() => {
    if (sessionStatus === "CONNECTED" && !onlyWhenAddressed) sendSimulatedUserMessage("hi");
  }, [sessionStatus, onlyWhenAddressed]);

  const handleSendTextMessage = () => {
    if (!userText.trim()) return;
    interrupt();

    try {
      sendUserText(userText.trim());
    } catch (err) {
      console.error("Failed to send via SDK", err);
    }

    setUserText("");
  };

  const handleTalkButtonDown = () => {
    if (sessionStatus !== "CONNECTED" || !isPTTActive) return;
    interrupt();
    sendClientEvent({ type: "input_audio_buffer.clear" }, "clear PTT buffer");
    muteMicrophone(false);
    setIsPTTUserSpeaking(true);
  };

  const handleTalkButtonUp = (cancelled = false) => {
    if (sessionStatus !== "CONNECTED" || !isPTTActive) return;
    muteMicrophone(true);
    setIsPTTUserSpeaking(false);
    if (cancelled) {
      sendClientEvent({ type: "input_audio_buffer.clear" }, "cancel PTT");
      return;
    }
    sendClientEvent({ type: "input_audio_buffer.commit" }, "commit PTT");
    // Search waits for the server to accept the audio before replying.
    if (agentSetKey !== "webSearch")
      sendClientEvent({ type: "response.create" }, "trigger response PTT");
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

  const handleSelectedAgentChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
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
    <div className="flex h-dvh flex-col overflow-y-auto bg-gray-100 text-gray-800">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2 lg:p-5 compact:py-1">
        <h1 className="text-lg font-semibold">
          <button className="flex items-center gap-2" onClick={() => window.location.reload()}>
            <Image src="/openai-logomark.svg" alt="OpenAI" width={20} height={20} />
            <span className="compact:max-md:sr-only">
              Realtime API <span className="text-gray-600">Agents</span>
            </span>
          </button>
        </h1>
        <div className="grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 sm:flex sm:w-auto compact:flex compact:w-auto">
          <label htmlFor="scenario" className="font-medium">
            Scenario
          </label>
          <select
            id="scenario"
            value={agentSetKey}
            onChange={handleAgentChange}
            className="min-w-0 cursor-pointer rounded-lg border border-gray-400 px-2 py-1"
          >
            {Object.keys(allAgentSets).map((agentKey) => (
              <option key={agentKey} value={agentKey}>
                {agentKey}
              </option>
            ))}
          </select>
          <label htmlFor="agent" className="font-medium sm:ml-4">
            Agent
          </label>
          <select
            id="agent"
            value={selectedAgent.name}
            onChange={handleSelectedAgentChange}
            className="min-w-0 cursor-pointer rounded-lg border border-gray-400 px-2 py-1"
          >
            {selectedAgentConfigSet.map((agent) => (
              <option key={agent.name} value={agent.name}>
                {agent.name}
              </option>
            ))}
          </select>
        </div>
      </header>

      <main className="flex min-h-68 flex-1 flex-col gap-2 px-2 max-[22rem]:min-h-60 md:min-h-44 md:flex-row compact:min-h-30 compact:flex-row">
        <Transcript
          userText={userText}
          setUserText={setUserText}
          onSendMessage={handleSendTextMessage}
          downloadRecording={downloadRecording}
          canSend={sessionStatus === "CONNECTED"}
        />

        {isEventsPaneExpanded && <Events />}
      </main>

      {/* SDK mute() controls the microphone. Mute playback on the element. */}
      <audio ref={audioElementRef} autoPlay muted={!isAudioPlaybackEnabled} hidden />
      {sessionStatus === "DISCONNECTED" && (
        <div className="shrink-0 px-3 pt-2 text-center text-xs text-balance wrap-anywhere sm:text-sm lg:pt-3 compact:pt-1 compact:text-xs">
          <label
            className="inline-flex min-h-6 items-center gap-2 text-sm font-medium"
            title={isPTTActive ? "Turn off Push to talk first" : undefined}
          >
            <input
              type="checkbox"
              checked={onlyWhenAddressed}
              onChange={(e) => setOnlyWhenAddressed(e.target.checked)}
              disabled={!preferencesReady || isPTTActive}
              className="h-4 w-4"
            />
            Only reply when addressed
          </label>
          <p>
            {onlyWhenAddressed
              ? "Calls are recorded locally. Each speech check is billable."
              : "Connect starts a billable greeting and records this call locally."}{" "}
            <a
              className="underline"
              href="https://developers.openai.com/api/docs/pricing"
              target="_blank"
              rel="noreferrer"
            >
              Check pricing
            </a>
          </p>
          <p className="text-gray-600">
            Voice {models.realtime} · Transcription {models.transcription} · Safety{" "}
            {models.guardrail}
            {agentSetKey === "chatSupervisor" && ` · Supervisor ${models.supervisor}`}
            {agentSetKey === "webSearch" &&
              ` · Web search ${models.supervisor} (billable). Ask public questions only.`}
            {agentSetKey === "customerServiceRetail" && ` · Returns ${models.returns}`}
          </p>
        </div>
      )}
      {connectionError && (
        <p role="alert" className="shrink-0 px-3 text-center text-sm text-red-700">
          {connectionError}
        </p>
      )}
      <BottomToolbar
        preferencesReady={preferencesReady}
        sessionStatus={sessionStatus}
        onToggleConnection={onToggleConnection}
        onlyWhenAddressed={onlyWhenAddressed}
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
    </div>
  );
}

export default App;
