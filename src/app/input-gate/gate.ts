import type { RealtimeSession } from '@openai/agents/realtime';

// Both checks must cover the same complete utterance, including the instruction.
export interface LocalChecks<Clip, Profile> {
  matchSpeaker(clip: Clip, profile: Profile): Promise<'match' | 'different' | 'uncertain'>;
  // Return only the instruction following a leading wake phrase, or null.
  readCommand(clip: Clip, wakePhrase: string): Promise<string | null>;
}

export function createInputGate<Clip, Profile>(
  session: Pick<RealtimeSession, 'sendMessage'>,
  checks: LocalChecks<Clip, Profile>,
  confirmUncertain: (command: string) => Promise<boolean>,
) {
  let enrollment: { profile: Profile; wakePhrase: string } | undefined;

  return {
    enroll(profile: Profile, wakePhrase: string) {
      if (!wakePhrase.trim()) throw new Error('Choose a wake phrase.');
      enrollment = { profile, wakePhrase: wakePhrase.trim() };
    },

    reset() {
      enrollment = undefined;
    },

    async submit(clip: Clip) {
      const current = enrollment;
      if (!current) return 'disabled';

      let command: string | undefined;
      let manual = false;
      try {
        const speaker = await checks.matchSpeaker(clip, current.profile);
        if (enrollment !== current) return 'disabled';
        if (speaker !== 'match' && speaker !== 'uncertain') return 'mismatch';

        command = (await checks.readCommand(clip, current.wakePhrase))?.trim();
        if (enrollment !== current) return 'disabled';
        if (!command) return 'no-command';
        if (speaker === 'uncertain') {
          const approved = await confirmUncertain(command);
          if (enrollment !== current) return 'disabled';
          if (approved !== true) return 'declined';
          manual = true;
        }
      } catch {
        return 'unavailable';
      }

      session.sendMessage(command);
      return manual ? 'confirmed' : 'accepted';
    },
  };
}

type Sample = { speaker: string; transcript: string };

// The offline example uses a speaker label and a local transcript in place of audio.
export const simulatedChecks: LocalChecks<Sample, string> = {
  async matchSpeaker({ speaker }, profile) {
    if (speaker === 'Overlap') return 'uncertain';
    return speaker === profile ? 'match' : 'different';
  },
  async readCommand({ transcript }, phrase) {
    return commandAfterWakePhrase(transcript, phrase);
  },
};

function commandAfterWakePhrase(transcript: string, wakePhrase: string) {
  const text = transcript.trimStart();
  const phrase = wakePhrase.trim().normalize().toLowerCase();
  if (!phrase) return null;

  // Compare at a boundary in the original text. A composed accent can change
  // the prefix length, and the instruction itself must keep its exact spelling.
  for (const boundary of text.matchAll(/[\s,:!?，：！？。]/gu)) {
    const prefix = text.slice(0, boundary.index).normalize().toLowerCase();
    if (prefix.length > phrase.length) break;
    if (prefix === phrase) {
      return (
        text
          .slice(boundary.index)
          .replace(/^[\s,:!?，：！？。]+/u, '')
          .trim() || null
      );
    }
  }
  return null;
}

// Use this as the note tool's execute function. Never take approval from model arguments.
export function createSaveNote(
  approve: (text: string) => Promise<boolean>,
  write: (text: string) => void | Promise<void>,
) {
  return async ({ text }: { text: string }) => {
    if ((await approve(text)) !== true) return 'Declined';
    await write(text);
    return 'Saved';
  };
}
