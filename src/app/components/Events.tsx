'use client';

import { CodeIcon } from '@radix-ui/react-icons';
import { useLayoutEffect } from 'react';
import { useEvent } from '@/app/contexts/EventContext';
import { useFollowScroll } from '@/app/hooks/useFollowScroll';

function Events() {
  const { loggedEvents, toggleExpand } = useEvent();
  const { ref, followLatest } = useFollowScroll();

  useLayoutEffect(() => followLatest(), [loggedEvents.length, followLatest]);

  return (
    <section
      className='session-panel flex min-h-20 basis-1/3 flex-col overflow-auto scroll-pt-14 wrap-anywhere md:basis-[45%] compact:basis-[45%]'
      ref={ref}
      aria-label='Logs'
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the log pane.
      tabIndex={0}
    >
      <div className='panel-heading sticky top-0 z-10'>
        <h2 className='font-semibold'>Logs</h2>
        <a href='#connection' className='sr-only focus:not-sr-only focus:underline'>
          Skip to controls
        </a>
      </div>
      {loggedEvents.length === 0 && (
        <div className='panel-empty'>
          <CodeIcon className='size-6 text-neutral-400 max-md:hidden compact:hidden' aria-hidden />
          No events yet
        </div>
      )}
      {loggedEvents.map((log) => {
        const isError =
          log.eventName.toLowerCase().includes('error') ||
          log.eventData?.response?.status_details?.error != null;

        return (
          <div
            key={log.id}
            className='shrink-0 border-b border-neutral-100 px-3 py-2 font-mono md:px-4 lg:px-5 @max-sm:px-3'
          >
            <button
              type='button'
              onClick={() => toggleExpand(log.id)}
              aria-expanded={log.expanded}
              className='flex min-h-6 w-full items-center gap-2 text-left'
            >
              <span className='sr-only'>{log.direction} </span>
              {log.direction === 'client' ? (
                <span aria-hidden className='text-violet-700'>
                  ▲
                </span>
              ) : (
                <span aria-hidden className='text-emerald-700'>
                  ▼
                </span>
              )}
              <span
                className={`flex-1 text-xs @sm:text-sm ${isError ? 'text-red-700' : 'text-gray-800'}`}
              >
                {log.eventName}
              </span>
              <span className='text-xs whitespace-nowrap text-gray-600'>{log.timestamp}</span>
            </button>
            {log.expanded && log.eventData && (
              <pre className='my-2 border-l-2 border-gray-200 pl-2 text-xs whitespace-pre-wrap'>
                {JSON.stringify(log.eventData, null, 2)}
              </pre>
            )}
          </div>
        );
      })}
    </section>
  );
}

export default Events;
