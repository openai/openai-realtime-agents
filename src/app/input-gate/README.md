# Speaker and wake phrase

Open [the offline example](http://localhost:3000/input-gate) with the dev server running. It uses a simulated speaker label and a typed transcript. No microphone, network recognition, API session or persistent profile is involved. The main demo's microphone and push-to-talk controls are unchanged.

1. Enroll Alex and test the default turn. Leave the note pending.
2. Switch to Sam and try the same wake phrase. The original note should still be waiting. Only **Save note** writes it.
3. Try **Overlapping voices** with `GPT，明天 review`. Review the text before sending it manually. Saving still needs separate approval.
4. Delete the profile to clear the page, including pending decisions. Choose a different phrase before enrolling again.

The typed demo accepts wake phrases up to 256 UTF-16 code units after trimming. It ignores case and accepts canonically equivalent spellings, so you can enter the accent in `Café` as part of `é` or as a separate combining mark. The note keeps its original spelling.

To check that approvals stay separate, queue two notes before saving either. Focus **Save note** and hold Enter. Only one note should be saved. Repeat with a double-click and with two identical notes.

## Connect local detectors

[The gate](gate.ts) accepts two local checks over the same complete utterance. Replace `simulatedChecks` with a `LocalChecks<Clip, Profile>` implementation for your own clip and profile types. Keep the clip unchanged until both checks finish. Match the speaker throughout the instruction. Return `uncertain` for noisy or overlapping voices and `different` for a mismatch. Only return command text from `readCommand` when a wake phrase leads the turn. Try a space, `,` or `，` after the phrase.

[The optional SDK example](session.ts) uses a separate WebSocket session with text replies. Supply your own review UI, storage and connection credentials. Connecting to Realtime incurs charges.

```ts
const session = createNoteSession(model, approveNote, writeNote);
const gate = createInputGate(session, localChecks, confirmUncertain);
await session.connect({ apiKey: ephemeralKey });

// After explicit consent, keep the enrolled profile on the device.
gate.enroll(profile, 'GPT');
await gate.submit(clip); // Repeat for each complete local utterance.
```

Submission reports whether the gate admitted the turn. Keep the session open for replies and tool approvals. When the user ends the session, call `gate.reset()`, resolve outstanding approval prompts with `false`, and call `session.close()`. Erase any stored profile when the user deletes it.

Only accepted or manually confirmed text goes to `session.sendMessage`. Rejected turns never send audio, add history, request a reply or interrupt existing work. Keep raw microphone audio out of the session. Attaching an unfiltered WebRTC track or using remote transcription would send audio before the decision. Keep permanent API keys on the server and recordings and voice profiles out of source control.

Speaker diarization distinguishes voices. Matching a consenting user's profile is a separate step, and recordings or synthetic voices can fool a matcher. Require independent authorization for real writes on the server. Show the exact tool arguments for each approval, as the agent can propose different text from the original turn.

[Offline tests](../../../tests/inputGate.test.ts) exercise the policy and SDK with mocked transport. They measure no recognition accuracy. For a real detector, measure false accepts, false rejects and added latency with bystanders saying the phrase, mixed English and Chinese, overlapping speech, replay and machinery noise.
