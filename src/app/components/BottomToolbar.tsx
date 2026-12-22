import React from "react";
import type { SessionStatus } from "@/app/types";

interface BottomToolbarProps {
  preferencesReady: boolean;
  sessionStatus: SessionStatus;
  onToggleConnection: () => void;
  onlyWhenAddressed: boolean;
  waitingForQuiet: boolean;
  isPTTActive: boolean;
  setIsPTTActive: (val: boolean) => void;
  isPTTUserSpeaking: boolean;
  handleTalkButtonDown: () => void;
  handleTalkButtonUp: (cancelled?: boolean) => void;
  isEventsPaneExpanded: boolean;
  setIsEventsPaneExpanded: (val: boolean) => void;
  isAudioPlaybackEnabled: boolean;
  setIsAudioPlaybackEnabled: (val: boolean) => void;
  codec: string;
  onCodecChange: (newCodec: string) => void;
}

function BottomToolbar({
  preferencesReady,
  sessionStatus,
  onToggleConnection,
  onlyWhenAddressed,
  waitingForQuiet,
  isPTTActive,
  setIsPTTActive,
  isPTTUserSpeaking,
  handleTalkButtonDown,
  handleTalkButtonUp,
  isEventsPaneExpanded,
  setIsEventsPaneExpanded,
  isAudioPlaybackEnabled,
  setIsAudioPlaybackEnabled,
  codec,
  onCodecChange,
}: BottomToolbarProps) {
  // Loss of focus or pointer capture must not leave the microphone open.
  const held = React.useRef<number | string | null>(null);
  const pressedAt = React.useRef(0);
  const release = React.useCallback(
    (cancelled = false) => {
      if (held.current === null) return;
      held.current = null;
      // A tap can leave less than the minimum audio needed for a commit.
      handleTalkButtonUp(cancelled || performance.now() - pressedAt.current < 150);
    },
    [handleTalkButtonUp],
  );

  React.useEffect(() => {
    if (sessionStatus !== "CONNECTED" || !isPTTActive) held.current = null;
    const cancel = () => release(true);
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [sessionStatus, isPTTActive, release]);

  const isConnected = sessionStatus === "CONNECTED";
  const isConnecting = sessionStatus === "CONNECTING";

  const handleCodecChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newCodec = e.target.value;
    onCodecChange(newCodec);
  };

  function getConnectionButtonLabel() {
    if (isConnected) return "Disconnect";
    if (isConnecting) return "Cancel";
    return "Connect";
  }

  function getConnectionButtonClasses() {
    const baseClasses = "text-white text-base p-2 w-28 rounded-md sm:w-36 compact:w-28";
    const cursorClass = "cursor-pointer";

    if (isConnected) {
      // Connected -> label "Disconnect" -> red
      return `bg-red-700 hover:bg-red-800 ${cursorClass} ${baseClasses}`;
    }
    // Allow cancellation while the microphone permission prompt is open.
    return `bg-black hover:bg-gray-900 ${cursorClass} ${baseClasses}`;
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 p-2 text-sm max-[22rem]:gap-x-1 max-[22rem]:px-1 sm:text-base lg:gap-x-8 lg:p-4 compact:gap-y-1 compact:py-1 compact:text-sm">
      <button
        type="button"
        id="connection"
        disabled={!preferencesReady}
        onClick={onToggleConnection}
        className={getConnectionButtonClasses()}
      >
        {getConnectionButtonLabel()}
      </button>

      {onlyWhenAddressed && (
        <p role="status" className="text-sm">
          {waitingForQuiet ? (
            "Waiting for quiet…"
          ) : (
            <>
              Try “Hey GPT<span className="max-[22rem]:hidden">, can you help me?</span>”
            </>
          )}
        </p>
      )}
      <div className={onlyWhenAddressed ? "hidden" : "flex flex-row items-center gap-2"}>
        <input
          id="push-to-talk"
          type="checkbox"
          checked={isPTTActive}
          onChange={(e) => setIsPTTActive(e.target.checked)}
          disabled={!preferencesReady || onlyWhenAddressed || isConnecting || isPTTUserSpeaking}
          className="w-4 h-4"
        />
        <label htmlFor="push-to-talk" className="flex min-h-6 items-center cursor-pointer">
          Push to talk
        </label>
        <button
          type="button"
          aria-pressed={isPTTUserSpeaking}
          onPointerDown={(e) => {
            if (e.button !== 0 || held.current !== null) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            held.current = e.pointerId;
            pressedAt.current = performance.now();
            handleTalkButtonDown();
          }}
          onPointerUp={(e) => {
            if (held.current === e.pointerId) release();
          }}
          onLostPointerCapture={(e) => {
            if (held.current === e.pointerId) release(true);
          }}
          onKeyDown={(e) => {
            if (e.key !== " " && e.key !== "Enter") return;
            e.preventDefault();
            if (e.repeat || held.current !== null) return;
            held.current = e.key;
            pressedAt.current = performance.now();
            handleTalkButtonDown();
          }}
          onKeyUp={(e) => {
            if (held.current === e.key) release();
          }}
          onBlur={() => release(true)}
          disabled={!isConnected || !isPTTActive}
          className={
            (isPTTUserSpeaking ? "bg-gray-300" : "bg-gray-200") +
            " touch-none select-none py-1 px-4 cursor-pointer rounded-md" +
            (!isPTTActive ? " bg-gray-100 text-gray-400" : "")
          }
        >
          Talk
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-[inherit] gap-y-1">
        <div className="flex flex-row items-center gap-1">
          <input
            id="audio-playback"
            disabled={!preferencesReady}
            type="checkbox"
            checked={isAudioPlaybackEnabled}
            onChange={(e) => setIsAudioPlaybackEnabled(e.target.checked)}
            className="w-4 h-4"
          />
          <label htmlFor="audio-playback" className="flex min-h-6 items-center cursor-pointer">
            Audio playback
          </label>
        </div>

        <div className="flex flex-row items-center gap-2">
          <input
            id="logs"
            type="checkbox"
            checked={isEventsPaneExpanded}
            onChange={(e) => setIsEventsPaneExpanded(e.target.checked)}
            className="w-4 h-4"
          />
          <label htmlFor="logs" className="flex min-h-6 items-center cursor-pointer">
            Logs
          </label>
        </div>

        <div className="flex flex-row items-center gap-2">
          <label htmlFor="codec-select" className="max-sm:sr-only compact:sr-only">
            Codec
          </label>
          {/*
            Codec selector – Lets you force the WebRTC track to use 8 kHz
            PCMU/PCMA so you can preview how the agent will sound
            (and how ASR/VAD will perform) when accessed via a
            phone network.  Selecting a codec reloads the page with ?codec=...
            which our App-level logic picks up and applies via a WebRTC monkey
            patch (see codecPatch.ts).
          */}
          <select
            id="codec-select"
            value={codec}
            onChange={handleCodecChange}
            className="cursor-pointer rounded-md border border-gray-400 px-1 py-1 sm:px-2"
          >
            <option value="opus">Opus (48 kHz)</option>
            <option value="pcmu">PCMU (8 kHz)</option>
            <option value="pcma">PCMA (8 kHz)</option>
          </select>
        </div>
      </div>
    </div>
  );
}

export default BottomToolbar;
