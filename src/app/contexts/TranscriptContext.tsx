'use client';

import type { RealtimeItem } from '@openai/agents/realtime';
import { createContext, type FC, type PropsWithChildren, useContext, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { syncHistory } from '@/app/lib/transcript';
import type { TranscriptItem } from '@/app/types';

type TranscriptContextValue = {
  transcriptItems: TranscriptItem[];
  addTranscriptMessage: (
    itemId: string,
    role: 'user' | 'assistant',
    text: string,
    isHidden?: boolean,
  ) => void;
  syncTranscriptHistory: (items: RealtimeItem[]) => void;
  appendTranscriptDelta: (itemId: string, delta: string) => void;
  addTranscriptBreadcrumb: (title: string, data?: Record<string, any>) => string;
  citeTranscriptMessage: (searchResponseId: string, messageId: string) => void;
  toggleTranscriptItemExpand: (itemId: string) => void;
  updateTranscriptItem: (itemId: string, updatedProperties: Partial<TranscriptItem>) => void;
};

const TranscriptContext = createContext<TranscriptContextValue | undefined>(undefined);

export const TranscriptProvider: FC<PropsWithChildren> = ({ children }) => {
  const [transcriptItems, setTranscriptItems] = useState<TranscriptItem[]>([]);

  function newTimestampPretty(): string {
    const now = new Date();
    const time = now.toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const ms = now.getMilliseconds().toString().padStart(3, '0');
    return `${time}.${ms}`;
  }

  const addTranscriptMessage: TranscriptContextValue['addTranscriptMessage'] = (
    itemId,
    role,
    text = '',
    isHidden = false,
  ) => {
    setTranscriptItems((prev) => {
      if (prev.some((log) => log.itemId === itemId && log.type === 'MESSAGE')) {
        // The server echoes the hidden greeting with the same ID.
        return prev;
      }

      const newItem: TranscriptItem = {
        itemId,
        type: 'MESSAGE',
        role,
        title: text,
        expanded: false,
        timestamp: newTimestampPretty(),
        createdAtMs: Date.now(),
        status: 'IN_PROGRESS',
        isHidden,
      };

      return [...prev, newItem];
    });
  };

  const syncTranscriptHistory = (items: RealtimeItem[]) => {
    setTranscriptItems((prev) => syncHistory(prev, items));
  };

  const appendTranscriptDelta = (itemId: string, delta: string) => {
    setTranscriptItems((prev) =>
      prev.map((item) =>
        item.itemId === itemId && item.type === 'MESSAGE'
          ? { ...item, title: (item.title ?? '') + delta }
          : item,
      ),
    );
  };

  const addTranscriptBreadcrumb: TranscriptContextValue['addTranscriptBreadcrumb'] = (
    title,
    data,
  ) => {
    const itemId = `breadcrumb-${uuidv4()}`;
    setTranscriptItems((prev) => [
      ...prev,
      {
        itemId,
        type: 'BREADCRUMB',
        title,
        data,
        expanded: false,
        timestamp: newTimestampPretty(),
        createdAtMs: Date.now(),
        status: 'DONE',
        isHidden: false,
      },
    ]);
    return itemId;
  };

  // Keep links on the lookup until the corresponding assistant message exists.
  const citeTranscriptMessage: TranscriptContextValue['citeTranscriptMessage'] = (
    searchResponseId,
    messageId,
  ) => {
    setTranscriptItems((prev) => {
      const search = prev.find(
        (item) => item.searchResponseId === searchResponseId && item.sources,
      );
      const message = prev.find((item) => item.itemId === messageId && item.role === 'assistant');
      if (!search || !message?.title?.trim()) return prev;
      return prev.map((item) => {
        if (item === search) return { ...item, sources: undefined };
        if (item === message) return { ...item, sources: search.sources };
        return item;
      });
    });
  };

  const toggleTranscriptItemExpand: TranscriptContextValue['toggleTranscriptItemExpand'] = (
    itemId,
  ) => {
    setTranscriptItems((prev) =>
      prev.map((log) => (log.itemId === itemId ? { ...log, expanded: !log.expanded } : log)),
    );
  };

  const updateTranscriptItem: TranscriptContextValue['updateTranscriptItem'] = (
    itemId,
    updatedProperties,
  ) => {
    setTranscriptItems((prev) =>
      prev.map((item) => (item.itemId === itemId ? { ...item, ...updatedProperties } : item)),
    );
  };

  return (
    <TranscriptContext.Provider
      value={{
        transcriptItems,
        addTranscriptMessage,
        syncTranscriptHistory,
        appendTranscriptDelta,
        addTranscriptBreadcrumb,
        citeTranscriptMessage,
        toggleTranscriptItemExpand,
        updateTranscriptItem,
      }}
    >
      {children}
    </TranscriptContext.Provider>
  );
};

export function useTranscript() {
  const context = useContext(TranscriptContext);
  if (!context) {
    throw new Error('useTranscript must be used within a TranscriptProvider');
  }
  return context;
}
