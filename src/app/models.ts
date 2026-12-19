// Next.js includes these public model IDs in the browser bundle. Keep credentials server-side.
export const realtimeModel = process.env.NEXT_PUBLIC_OPENAI_REALTIME_MODEL?.trim();
export const returnsModel = process.env.NEXT_PUBLIC_OPENAI_RETURNS_MODEL?.trim();
export const supervisorModel =
  process.env.NEXT_PUBLIC_OPENAI_SUPERVISOR_MODEL?.trim() || 'gpt-4.1';
export const guardrailModel =
  process.env.NEXT_PUBLIC_OPENAI_GUARDRAIL_MODEL?.trim() || 'gpt-4o-mini';
export const transcriptionModel =
  process.env.NEXT_PUBLIC_OPENAI_TRANSCRIPTION_MODEL?.trim() || 'gpt-4o-mini-transcribe';
export const migrationGuide = 'https://developers.openai.com/api/docs/deprecations#migration-guidance';

export function shutdownNotice(model: string | undefined) {
  switch (model) {
    case 'gpt-4.1':
    case 'gpt-4.1-2025-04-14':
    case 'gpt-4o-mini':
    case 'gpt-4o-mini-2024-07-18':
      return `${model} shuts down January 14, 2027. Consider gpt-6-luna.`;
    case 'gpt-4o-mini-transcribe':
    case 'gpt-4o-mini-transcribe-2025-12-15':
      return `${model} shuts down February 26, 2027. Consider gpt-live-transcribe.`;
    case 'gpt-realtime':
    case 'gpt-realtime-2025-08-28':
      return `${model} shuts down January 20, 2027. Consider gpt-realtime-2.1.`;
    case 'gpt-realtime-mini':
    case 'gpt-realtime-mini-2025-12-15':
      return `${model} shuts down January 20, 2027. Consider gpt-realtime-2.1-mini.`;
    case 'gpt-4o-realtime-preview-2025-06-03':
      return `${model} has shut down. Consider gpt-realtime-1.5.`;
    case 'o4-mini':
    case 'o4-mini-2025-04-16':
      return `${model} has shut down. Consider gpt-5.6-terra.`;
  }
}
