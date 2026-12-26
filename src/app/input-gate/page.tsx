'use client';

import { type ComponentProps, useId, useState } from 'react';
import {
  createInputGate,
  createSaveNote,
  maxSimulatedWakePhraseLength,
  simulatedChecks,
} from './gate';

const feedback = {
  disabled: 'Enroll Alex to try a turn.',
  mismatch: 'Ignored. The speaker did not match Alex.',
  'no-command': 'Ignored. Start with the wake phrase, then add a note.',
  unavailable: 'Local checks failed. Nothing sent.',
  declined: 'Discarded. Nothing sent.',
  confirmed: 'Sent manually to the agent.',
  accepted: 'Speaker and phrase matched. Sent to the agent.',
};

const example = 'GPT, the design review is on Thursday.';
const primary =
  'rounded-md bg-black px-4 py-2.5 font-medium text-white hover:bg-gray-800 disabled:bg-gray-300 disabled:text-gray-600';
const secondary =
  'rounded-md border border-gray-500 bg-white px-4 py-2.5 font-medium hover:bg-gray-50';
const field =
  'mt-1.5 block w-full rounded-md border border-gray-500 px-3 py-2.5 text-base font-normal disabled:bg-gray-50';

type Review = { text: string; decide: (approved: boolean) => void };

function useReviews() {
  const [queue, setQueue] = useState<Review[]>([]);
  return {
    pending: queue[0],
    count: queue.length,
    request(text: string) {
      return new Promise<boolean>((decide) => {
        setQueue((items) => [...items, { text, decide }]);
      });
    },
    decide(approved: boolean) {
      queue[0].decide(approved);
      setQueue((items) => items.slice(1));
    },
    clear() {
      for (const request of queue) request.decide(false);
      setQueue([]);
    },
  };
}

// The next queued note can appear under the same focused button. Require a
// fresh gesture before acting on it, even if the two notes have identical text.
function ActionButton({ onClick, ...props }: ComponentProps<'button'>) {
  return (
    <button
      type='button'
      {...props}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
      }}
      onClick={(event) => {
        if (event.detail <= 1) onClick?.(event);
      }}
    />
  );
}

function Confirmation({
  reviews,
  action,
}: {
  reviews: ReturnType<typeof useReviews>;
  action: 'Send manually' | 'Save note';
}) {
  const textId = useId();
  return (
    <fieldset aria-label={action} className='min-w-0 space-y-3 rounded-md bg-gray-50 p-4'>
      <p id={textId} className='whitespace-pre-wrap break-words text-base'>
        {reviews.pending.text}
      </p>
      <div className='flex flex-wrap gap-2'>
        <ActionButton
          className={primary}
          aria-describedby={textId}
          onClick={() => reviews.decide(true)}
        >
          {action}
        </ActionButton>
        <ActionButton
          className={secondary}
          aria-label={action === 'Send manually' ? 'Discard unsent turn' : 'Discard note'}
          aria-describedby={textId}
          onClick={() => reviews.decide(false)}
        >
          Discard
        </ActionButton>
      </div>
    </fieldset>
  );
}

export default function InputGatePage() {
  const [enrolled, setEnrolled] = useState(false);
  const [phrase, setPhrase] = useState('GPT');
  const phraseLength = phrase.trim().length;
  const phraseTooLong = phraseLength > maxSimulatedWakePhraseLength;
  const [speaker, setSpeaker] = useState('Alex');
  const [transcript, setTranscript] = useState(example);
  const [status, setStatus] = useState(feedback.disabled);
  const manual = useReviews();
  const saves = useReviews();
  const [notes, setNotes] = useState<string[]>([]);

  const [gate] = useState(() => {
    const saveNote = createSaveNote(saves.request, (text) => setNotes((saved) => [...saved, text]));
    // Offline stand-in for a RealtimeSession. Every admitted turn proposes one note.
    return createInputGate(
      {
        sendMessage(text) {
          if (typeof text === 'string') void saveNote({ text });
        },
      },
      simulatedChecks,
      manual.request,
    );
  });

  function toggleProfile() {
    if (enrolled) {
      gate.reset();
      manual.clear();
      saves.clear();
      setNotes([]);
      setSpeaker('Alex');
      setPhrase('GPT');
      setTranscript(example);
      setStatus(feedback.disabled);
    } else {
      gate.enroll('Alex', phrase);
      setStatus('Try Alex first, then switch to a bystander.');
    }
    setEnrolled(!enrolled);
  }

  async function tryTurn() {
    const outcome = await gate.submit({ speaker, transcript });
    setStatus(feedback[outcome]);
  }

  return (
    <main className='min-h-screen bg-gray-100 px-4 py-8 text-sm text-gray-950 sm:py-14'>
      <div className='mx-auto max-w-4xl'>
        <p className='font-medium text-gray-600'>Realtime API Agents · Offline example</p>
        <h1 className='mt-2 text-3xl font-semibold tracking-tight'>Speaker and wake phrase</h1>
        <p className='mt-2 leading-6 text-gray-600'>
          Try a simulated speaker check with typed examples. No microphone or API key needed.
        </p>
        <div className='mt-6 grid items-start gap-4 md:grid-cols-2'>
          <section className='min-w-0 space-y-5 rounded-lg border bg-white p-5 sm:p-6'>
            <h2 className='text-lg font-semibold'>Local input</h2>
            <label className='block font-medium'>
              Wake phrase
              <input
                className={field}
                value={phrase}
                aria-invalid={phraseTooLong}
                disabled={enrolled}
                onChange={(e) => setPhrase(e.target.value)}
              />
            </label>
            {phraseTooLong && (
              <p role='alert' className='text-red-700'>
                Shorten the wake phrase to {maxSimulatedWakePhraseLength} UTF-16 code units or
                fewer.
              </p>
            )}
            <div>
              <ActionButton
                className={enrolled ? secondary : primary}
                disabled={!phraseLength || phraseTooLong}
                onClick={toggleProfile}
              >
                {enrolled ? 'Delete profile and notes' : 'Enroll Alex (simulated)'}
              </ActionButton>
              <p className='mt-2 text-gray-600'>
                The profile and notes last only until reload or deletion.
              </p>
            </div>
            <label className='block border-t pt-5 font-medium'>
              Speaker
              <select
                className={`${field} h-12`}
                value={speaker}
                onChange={(e) => setSpeaker(e.target.value)}
              >
                <option>Alex</option>
                <option value='Sam'>Sam (bystander)</option>
                <option value='Overlap'>Overlapping voices</option>
              </select>
            </label>
            <label className='block font-medium'>
              Local transcript
              <textarea
                className={field}
                rows={2}
                value={transcript}
                autoComplete='off'
                onChange={(e) => setTranscript(e.target.value)}
              />
            </label>
            <ActionButton
              className={primary}
              disabled={!enrolled || !transcript.trim() || !!manual.pending}
              onClick={tryTurn}
            >
              Test turn
            </ActionButton>
            <div role='status' className='text-gray-700'>
              {manual.pending ? 'Uncertain speaker. Review before sending manually.' : status}
            </div>
            {manual.pending && <Confirmation action='Send manually' reviews={manual} />}
          </section>
          <section className='min-w-0 space-y-5 rounded-lg border bg-white p-5 sm:p-6'>
            <h2 className='text-lg font-semibold'>Note-taking agent</h2>
            <div aria-live='polite' className='space-y-3'>
              {saves.pending ? (
                <>
                  <p className='font-medium'>Awaiting approval · {saves.count}</p>
                  <Confirmation action='Save note' reviews={saves} />
                </>
              ) : (
                <p className='text-gray-600'>No pending requests. Each note needs your approval.</p>
              )}
            </div>
            <h3 className='border-t pt-5 font-medium'>Saved notes · {notes.length}</h3>
            <ul className='list-disc space-y-3 pl-5' aria-live='polite'>
              {notes.map((text, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: Notes are append-only until reset and can have identical text.
                <li className='whitespace-pre-wrap break-words' key={i}>
                  {text}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
