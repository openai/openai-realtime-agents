import { z } from 'zod';

export type SessionStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED';

export interface TranscriptItem {
  itemId: string;
  type: 'MESSAGE' | 'BREADCRUMB';
  role?: 'user' | 'assistant';
  title?: string;
  data?: Record<string, any>;
  expanded: boolean;
  timestamp: string;
  createdAtMs: number;
  status: 'IN_PROGRESS' | 'DONE';
  isHidden: boolean;
  guardrailResult?: GuardrailOutput;
  searchResponseId?: string;
  sources?: { url: string; title: string }[];
}

export interface LoggedEvent {
  id: string;
  direction: 'client' | 'server';
  expanded: boolean;
  timestamp: string;
  eventName: string;
  eventData: Record<string, any>; // can have arbitrary objects logged
}

export const GuardrailOutputZod = z.object({
  moderationRationale: z.string(),
  moderationCategory: z.enum(['OFFENSIVE', 'OFF_BRAND', 'VIOLENCE', 'NONE']),
});

// The original text is supplied locally, outside the strict response schema.
export type GuardrailOutput = z.infer<typeof GuardrailOutputZod> & { testText: string };
