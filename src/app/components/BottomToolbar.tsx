import React from 'react';
import type { SessionStatus } from '@/app/types';
import Select from './Select';

interface BottomToolbarProps {
  preferencesReady: boolean;
  sessionStatus: SessionStatus;
  onToggleConnection: () => void;
  onlyWhenAddressed: boolean;
  setOnlyWhenAddressed: (val: boolean) => void;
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
  setOnlyWhenAddressed,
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
    if (sessionStatus !== 'CONNECTED' || !isPTTActive) held.current = null;
    const cancel = () => release(true);
    window.addEventListener('blur', cancel);
    return () => window.removeEventListener('blur', cancel);
  }, [sessionStatus, isPTTActive, release]);

  const isConnected = sessionStatus === 'CONNECTED';
  const isConnecting = sessionStatus === 'CONNECTING';
  const isDisconnected = sessionStatus === 'DISCONNECTED';

  return (
    <div className='session-controls'>
      <div className='control-group'>
        <button
          type='button'
          id='connection'
          aria-describedby={isDisconnected ? 'call-notice' : undefined}
          disabled={!preferencesReady}
          onClick={onToggleConnection}
          className={`h-10 w-28 rounded-full max-[24rem]:h-9 max-[24rem]:w-24 text-sm font-medium text-white disabled:opacity-60 compact:h-8 compact:w-24 ${
            isConnected ? 'bg-red-700 hover:bg-red-800' : 'bg-neutral-950 hover:bg-neutral-800'
          }`}
        >
          {isConnected ? 'Disconnect' : isConnecting ? 'Cancel' : 'Connect'}
        </button>
        {onlyWhenAddressed && (
          <p role='status' className='col-span-2 justify-self-end'>
            {waitingForQuiet ? (
              'Waiting for quiet…'
            ) : (
              <>
                Try “Hey GPT
                <span className='max-sm:hidden lg:max-xl:hidden compact:hidden'>
                  , can you help me?
                </span>
                ”
              </>
            )}
          </p>
        )}
        <div
          className={
            onlyWhenAddressed
              ? 'hidden'
              : 'col-span-2 flex flex-wrap items-center justify-self-end gap-2'
          }
        >
          <label className='session-option'>
            <input
              id='push-to-talk'
              type='checkbox'
              checked={isPTTActive}
              onChange={(e) => setIsPTTActive(e.target.checked)}
              disabled={!preferencesReady || onlyWhenAddressed || isConnecting || isPTTUserSpeaking}
            />
            Push to talk
          </label>
          <button
            type='button'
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
              if (e.key !== ' ' && e.key !== 'Enter') return;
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
            hidden={!isPTTActive}
            className='h-8 touch-none select-none rounded-lg bg-neutral-100 px-3 font-medium hover:bg-neutral-200 disabled:text-neutral-500 aria-pressed:bg-neutral-900 aria-pressed:text-white'
          >
            Talk
          </button>
        </div>

        {isDisconnected && (
          <label
            className='session-option col-span-2'
            title={isPTTActive ? 'Turn off Push to talk first' : undefined}
          >
            <input
              type='checkbox'
              checked={onlyWhenAddressed}
              onChange={(e) => setOnlyWhenAddressed(e.target.checked)}
              disabled={!preferencesReady || isPTTActive}
            />
            Only reply when addressed
          </label>
        )}
      </div>
      <div className='control-group'>
        <label className={`session-option ${isDisconnected ? 'justify-self-end' : ''}`}>
          <input
            id='logs'
            type='checkbox'
            checked={isEventsPaneExpanded}
            onChange={(e) => setIsEventsPaneExpanded(e.target.checked)}
          />
          Logs
        </label>

        <label className={`session-option ${isDisconnected ? '' : 'col-span-2 justify-self-end'}`}>
          <input
            id='audio-playback'
            disabled={!preferencesReady}
            type='checkbox'
            checked={isAudioPlaybackEnabled}
            onChange={(e) => setIsAudioPlaybackEnabled(e.target.checked)}
          />
          Audio playback
        </label>

        <div
          className={`flex items-center gap-2 ${isDisconnected ? 'col-span-2 justify-self-end' : 'col-span-full justify-between'}`}
        >
          <label
            htmlFor='codec-select'
            className={`font-medium text-neutral-600 compact:sr-only ${isDisconnected ? 'max-md:sr-only' : ''}`}
          >
            Codec
          </label>
          <Select
            id='codec-select'
            value={codec}
            onChange={(event) => onCodecChange(event.target.value)}
          >
            <option value='opus'>Opus (48 kHz)</option>
            <option value='pcmu'>PCMU (8 kHz)</option>
            <option value='pcma'>PCMA (8 kHz)</option>
          </Select>
        </div>
      </div>
    </div>
  );
}

export default BottomToolbar;
