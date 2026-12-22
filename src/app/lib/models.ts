// Read at request time on the server. Only these model IDs are sent to the browser.
export function getModels() {
  return {
    realtime: process.env.OPENAI_REALTIME_MODEL?.trim() || 'gpt-realtime-2.1',
    transcription: process.env.OPENAI_TRANSCRIPTION_MODEL?.trim() || 'gpt-live-transcribe',
    supervisor: process.env.OPENAI_SUPERVISOR_MODEL?.trim() || 'gpt-6-luna',
    guardrail: process.env.OPENAI_GUARDRAIL_MODEL?.trim() || 'gpt-6-luna',
    returns: process.env.OPENAI_RETURNS_MODEL?.trim() || 'gpt-6.2-sol',
  };
}

export type Models = ReturnType<typeof getModels>;
