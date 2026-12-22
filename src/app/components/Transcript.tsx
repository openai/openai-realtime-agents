'use client';

import { ClipboardCopyIcon, DownloadIcon } from '@radix-ui/react-icons';
import Image from 'next/image';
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
    <div className='flex min-h-0 min-w-0 flex-1 flex-col rounded-xl bg-white'>
      <div className='relative flex min-h-0 flex-1 flex-col'>
        <div className='flex items-center justify-between gap-2 border-b border-gray-200 px-3 py-2 lg:px-6 lg:py-3 compact:py-1 compact:px-2'>
          <h2 className='font-semibold'>Transcript</h2>
          <div className='flex gap-x-2'>
            <button
              type='button'
              onClick={handleCopyTranscript}
              className='min-h-8 w-20 text-sm lg:w-24 rounded-md bg-gray-200 hover:bg-gray-300 flex items-center justify-center gap-x-1'
            >
              <ClipboardCopyIcon />
              {justCopied ? 'Copied!' : 'Copy'}
            </button>
            <button
              type='button'
              onClick={downloadRecording}
              className='min-h-8 w-24 text-sm lg:w-40 compact:max-sm:w-9 rounded-md bg-gray-200 hover:bg-gray-300 flex items-center justify-center gap-x-1'
            >
              <DownloadIcon />
              <span className='compact:max-sm:sr-only'>
                Download<span className='max-lg:sr-only'> Audio</span>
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
        <div
          ref={transcriptRef}
          role='log'
          aria-label='Transcript'
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the transcript.
          tabIndex={0}
          className='flex min-h-0 flex-1 flex-col gap-y-4 overflow-auto p-3 wrap-anywhere lg:p-4 compact:py-1 [&_pre]:whitespace-pre-wrap [&_a]:underline'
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
                  isUser ? 'bg-gray-900 text-gray-100' : 'bg-gray-100 text-black'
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
                            isUser ? 'text-gray-300' : 'text-gray-600'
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
                    className='flex shrink-0 flex-col items-start text-sm text-gray-600'
                  >
                    <span className='text-xs font-mono'>{timestamp}</span>
                    {data ? (
                      <button
                        type='button'
                        aria-expanded={expanded}
                        className='min-h-6 max-w-full text-left font-mono whitespace-pre-wrap text-gray-800'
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
                      <span className='max-w-full font-mono whitespace-pre-wrap text-gray-800'>
                        {title}
                      </span>
                    )}
                    {sources}
                    {expanded && data && (
                      <div className='max-w-full text-left text-gray-800'>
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

      <div className='flex shrink-0 items-center gap-2 border-t border-gray-200 p-2 lg:p-4 compact:py-1'>
        <input
          id='message'
          ref={inputRef}
          type='text'
          value={userText}
          onChange={(e) => setUserText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canSend) {
              onSendMessage();
            }
          }}
          aria-label='Message'
          className='min-w-0 flex-1 px-2 py-2 placeholder:text-gray-600 lg:px-4'
          placeholder='Type a message...'
        />
        <button
          type='button'
          onClick={onSendMessage}
          disabled={!canSend || !userText.trim()}
          className='bg-gray-900 text-white rounded-full px-2 py-2 disabled:opacity-50'
        >
          <Image src='/arrow.svg' alt='Send' width={24} height={24} />
        </button>
      </div>
    </div>
  );
}

export default Transcript;
