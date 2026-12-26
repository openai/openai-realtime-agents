'use client';

import {
  ArrowUpIcon,
  ChatBubbleIcon,
  CheckIcon,
  ClipboardCopyIcon,
  DownloadIcon,
} from '@radix-ui/react-icons';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { useTranscript } from '@/app/contexts/TranscriptContext';
import { useFollowScroll } from '@/app/hooks/useFollowScroll';
import type { TranscriptItem } from '@/app/types';
import { GuardrailChip } from './GuardrailChip';

export interface TranscriptProps {
  userText: string;
  setUserText: (val: string) => void;
  onSendMessage: () => void;
  canSend: boolean;
  downloadRecording: () => void;
}

function Transcript({
  userText,
  setUserText,
  onSendMessage,
  canSend,
  downloadRecording,
}: TranscriptProps) {
  const { transcriptItems, toggleTranscriptItemExpand } = useTranscript();
  const { ref: transcriptRef, followLatest } = useFollowScroll();
  const previousItems = useRef<TranscriptItem[]>([]);
  const [justCopied, setJustCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    const prevLogs = previousItems.current;
    const hasNewMessage = transcriptItems.length > prevLogs.length;
    const hasUpdatedMessage = transcriptItems.some((newItem, index) => {
      const oldItem = prevLogs[index];
      return (
        oldItem &&
        (newItem.isHidden !== oldItem.isHidden ||
          newItem.title !== oldItem.title ||
          newItem.sources !== oldItem.sources ||
          newItem.data !== oldItem.data ||
          newItem.guardrailResult !== oldItem.guardrailResult)
      );
    });

    if (hasNewMessage || hasUpdatedMessage) {
      followLatest();
    }

    previousItems.current = transcriptItems;
  }, [transcriptItems, followLatest]);

  // Avoid opening the virtual keyboard when a voice session starts.
  useEffect(() => {
    if (canSend && inputRef.current && window.matchMedia('(pointer: fine)').matches) {
      inputRef.current.focus();
    }
  }, [canSend]);

  const hasTranscript = transcriptItems.some((item) => !item.isHidden);

  const handleCopyTranscript = async () => {
    if (!transcriptRef.current) return;
    try {
      // biome-ignore lint/performance/useDomNodeTextContent: Copy the visible transcript with rendered line breaks.
      await navigator.clipboard.writeText(transcriptRef.current.innerText);
      setJustCopied(true);
      setTimeout(() => setJustCopied(false), 1500);
    } catch (error) {
      console.error('Failed to copy transcript:', error);
    }
  };

  return (
    <div
      className={`session-panel flex flex-1 flex-col overflow-hidden ${
        hasTranscript
          ? 'min-h-44 md:min-h-52 compact:min-h-34'
          : 'min-h-35 max-[24rem]:min-h-32 md:min-h-48 compact:min-h-28'
      }`}
    >
      <div className='flex min-h-0 flex-1 flex-col'>
        <div className='panel-heading'>
          <h2 className='font-semibold'>Transcript</h2>
          <div className='-mr-2 flex gap-1'>
            <button
              type='button'
              onClick={handleCopyTranscript}
              disabled={!hasTranscript}
              className='panel-action'
              title='Copy transcript'
            >
              {justCopied ? <CheckIcon aria-hidden /> : <ClipboardCopyIcon aria-hidden />}
              <span className='@max-[22rem]:sr-only compact:sr-only'>
                {justCopied ? 'Copied!' : 'Copy'}
              </span>
            </button>
            <button
              type='button'
              onClick={downloadRecording}
              disabled={!canSend && !hasTranscript}
              className='panel-action'
              title='Download audio'
            >
              <DownloadIcon aria-hidden />
              <span className='@max-[22rem]:sr-only compact:sr-only'>
                Download<span className='max-lg:sr-only'> audio</span>
              </span>
            </button>
          </div>
        </div>
        <a
          href='#message'
          className='sr-only bg-white focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:underline'
        >
          Skip to message
        </a>
        {!hasTranscript && (
          <div className='panel-empty'>
            <ChatBubbleIcon
              className='size-6 text-neutral-400 max-md:hidden compact:hidden'
              aria-hidden
            />
            No messages yet
          </div>
        )}
        <div
          ref={transcriptRef}
          role='log'
          aria-label='Transcript'
          tabIndex={hasTranscript ? 0 : -1}
          className={
            hasTranscript
              ? 'flex min-h-0 flex-1 flex-col gap-y-4 overflow-auto focus-visible:-outline-offset-2 p-3 wrap-anywhere md:p-4 lg:p-5 compact:py-1 [&_pre]:whitespace-pre-wrap [&_a]:underline'
              : 'sr-only'
          }
        >
          {[...transcriptItems]
            .sort((a, b) => a.createdAtMs - b.createdAtMs)
            .map((item) => {
              const {
                itemId,
                type,
                role,
                data,
                expanded,
                timestamp,
                title = '',
                isHidden,
                guardrailResult,
              } = item;

              if (isHidden) {
                return null;
              }

              const sources = item.sources?.map(({ url, title }) => (
                <a
                  key={url}
                  href={url}
                  target='_blank'
                  rel='noopener noreferrer'
                  className='block max-w-full py-1 text-sm font-medium text-blue-700 underline-offset-2 hover:text-blue-900'
                >
                  {title} <span className='text-xs text-gray-600'>{new URL(url).hostname} ↗</span>
                </a>
              ));

              if (type === 'MESSAGE') {
                const isUser = role === 'user';
                const containerClasses = `flex shrink-0 justify-end flex-col ${
                  isUser ? 'items-end' : 'items-start'
                }`;
                const bubbleBase = `p-3 ${
                  isUser ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-950'
                }`;
                const isBracketedMessage = title.startsWith('[') && title.endsWith(']');
                const messageStyle = isBracketedMessage ? 'italic' : '';
                const displayTitle = isBracketedMessage ? title.slice(1, -1) : title;

                return (
                  <div key={itemId} className={containerClasses}>
                    <div className='max-w-[min(100%,32rem)]'>
                      <div
                        className={`${bubbleBase} rounded-t-xl ${
                          guardrailResult ? '' : 'rounded-b-xl'
                        }`}
                      >
                        <div
                          className={`text-xs ${
                            isUser ? 'text-neutral-300' : 'text-neutral-600'
                          } font-mono`}
                        >
                          {timestamp}
                        </div>
                        <div className={`whitespace-pre-wrap ${messageStyle}`}>
                          <ReactMarkdown>{displayTitle}</ReactMarkdown>
                        </div>
                        {sources}
                      </div>
                      {guardrailResult && (
                        <div className='bg-gray-200 px-3 py-2 rounded-b-xl'>
                          <GuardrailChip guardrailResult={guardrailResult} />
                        </div>
                      )}
                    </div>
                  </div>
                );
              } else if (type === 'BREADCRUMB') {
                return (
                  <div
                    key={itemId}
                    className='flex shrink-0 flex-col items-start text-sm text-neutral-600'
                  >
                    <span className='text-xs font-mono'>{timestamp}</span>
                    {data ? (
                      <button
                        type='button'
                        aria-expanded={expanded}
                        className='min-h-6 max-w-full text-left font-mono whitespace-pre-wrap text-neutral-800'
                        onClick={() => toggleTranscriptItemExpand(itemId)}
                      >
                        <span
                          aria-hidden
                          className={`mr-1 inline-block select-none motion-safe:transition-transform ${
                            expanded ? 'rotate-90' : 'rotate-0'
                          }`}
                        >
                          ▶
                        </span>
                        {title}
                      </button>
                    ) : (
                      <span className='max-w-full font-mono whitespace-pre-wrap text-neutral-800'>
                        {title}
                      </span>
                    )}
                    {sources}
                    {expanded && data && (
                      <div className='max-w-full text-left text-neutral-800'>
                        <pre className='border-l-2 ml-1 border-gray-200 whitespace-pre-wrap wrap-break-word font-mono text-xs mb-2 mt-2 pl-2'>
                          {JSON.stringify(data, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              } else {
                // Fallback if type is neither MESSAGE nor BREADCRUMB
                return (
                  <div
                    key={itemId}
                    className='flex justify-center text-gray-500 text-sm italic font-mono'
                  >
                    Unknown item type: {type} <span className='ml-2 text-xs'>{timestamp}</span>
                  </div>
                );
              }
            })}
        </div>
      </div>

      <div className='m-2 flex shrink-0 items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-1.5 pl-3 focus-within:border-neutral-500 md:m-4 md:pl-4 compact:m-1 compact:py-1'>
        <input
          id='message'
          ref={inputRef}
          type='text'
          value={userText}
          onChange={(e) => setUserText(e.target.value)}
          onKeyDown={(e) => {
            // Some IMEs clear isComposing before the Enter keydown that commits a candidate.
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === 'Enter' && canSend) {
              onSendMessage();
            }
          }}
          aria-label='Message'
          className='min-w-0 flex-1 rounded-sm py-1 placeholder:text-neutral-500 focus-visible:outline-hidden md:text-sm'
          placeholder='Type a message…'
        />
        <button
          type='button'
          onClick={onSendMessage}
          aria-label='Send'
          disabled={!canSend || !userText.trim()}
          className='rounded-full bg-neutral-950 p-1.5 text-white hover:bg-neutral-800 disabled:bg-neutral-300'
        >
          <ArrowUpIcon className='size-5' aria-hidden />
        </button>
      </div>
    </div>
  );
}

export default Transcript;
