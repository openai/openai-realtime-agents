import { RealtimeAgent, RealtimeSession, tool } from '@openai/agents/realtime';
import { z } from 'zod';
import { createSaveNote } from './gate';

// Optional SDK version of the page's offline note taker. Leave the microphone
// disconnected so only text admitted by the local gate enters the session.
export function createNoteSession(
  model: string,
  approve: (text: string) => Promise<boolean>,
  write: (text: string) => void | Promise<void>,
) {
  const agent = new RealtimeAgent({
    name: 'noteTaker',
    instructions: 'Propose each note verbatim. Only report a save after the tool confirms it.',
    tools: [
      tool({
        name: 'save_note',
        description: 'Ask the user for permission to save this note.',
        parameters: z.object({ text: z.string().min(1) }),
        execute: createSaveNote(approve, write),
      }),
    ],
  });
  return new RealtimeSession(agent, {
    model,
    transport: 'websocket',
    config: { outputModalities: ['text'] },
  });
}
