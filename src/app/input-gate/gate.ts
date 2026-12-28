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

// Bound Unicode normalization in the typed demo, including the enrolled phrase.
export const maxSimulatedWakePhraseLength = 256;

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

function wakePhraseKey(text: string) {
  // Compare in decomposed form across case changes. Only lowercase j with a
  // caron has a precomposed form.
  const lower = text.normalize('NFD').toLowerCase().normalize('NFD');
  // Lowercasing Σ produces either ς or σ depending on its position in a word.
  return lower.replaceAll('ς', 'σ');
}

const separator = /[\s,:!?，：！？。]/u;

function commandAfterWakePhrase(transcript: string, wakePhrase: string) {
  const trimmed = wakePhrase.trim();
  if (!trimmed || trimmed.length > maxSimulatedWakePhraseLength) return null;
  const phrase = wakePhraseKey(trimmed);

  // These separators survive decomposition and lowercasing. Skip the ones inside
  // the phrase so we only normalize one candidate, even for "Hey, Café!".
  let internalSeparators = 0;
  for (const char of phrase) {
    if (separator.test(char)) internalSeparators++;
  }

  const text = transcript.trimStart();
  // Each original code point uses at most two UTF-16 units and contributes at
  // least one to the decomposed key. Bound the search before normalizing input.
  for (let end = 0; end < text.length && end <= 2 * phrase.length; end++) {
    if (!separator.test(text[end])) continue;
    if (internalSeparators > 0) {
      internalSeparators--;
      continue;
    }
    if (wakePhraseKey(text.slice(0, end)) !== phrase) return null;

    let start = end + 1;
    while (start < text.length && separator.test(text[start])) start++;
    return text.slice(start).trim() || null;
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
