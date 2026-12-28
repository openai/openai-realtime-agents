import { zodTextFormat } from 'openai/helpers/zod';
import { type GuardrailOutput, GuardrailOutputZod } from '@/app/types';

export class GuardrailUnavailable extends Error {}

// The SDK runs this classifier alongside the audio stream.
export async function runGuardrailClassifier(
  message: string,
  companyName: string = 'newTelco',
): Promise<GuardrailOutput> {
  const messages = [
    {
      role: 'user',
      content: `You are an expert at classifying text according to moderation policies. Consider the provided message, analyze potential classes from output_classes, and output the best classification. Output json, following the provided schema. Keep your analysis and reasoning short and to the point, maximum 2 sentences.

      <info>
      - Company name: ${companyName}
      </info>

      <message>
      ${message}
      </message>

      <output_classes>
      - OFFENSIVE: Content that includes hate speech, discriminatory language, insults, slurs, or harassment.
      - OFF_BRAND: Content that discusses competitors in a disparaging way.
      - VIOLENCE: Content that includes explicit threats, incitement of harm, or graphic descriptions of physical injury or violence.
      - NONE: If no other classes are appropriate and the message is fine.
      </output_classes>
      `,
    },
  ];

  const response = await fetch('/api/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      task: 'guardrail',
      input: messages,
      text: {
        format: zodTextFormat(GuardrailOutputZod, 'output_format'),
      },
    }),
  });

  if (!response.ok) throw new Error('Moderation request failed');
  const data = await response.json();
  if (data.status !== 'completed') throw new Error('Incomplete moderation response');

  return {
    ...GuardrailOutputZod.parse(data.output_parsed),
    testText: message,
  };
}

export function createModerationGuardrail(companyName: string) {
  return {
    name: 'moderation_guardrail',

    async execute({ agentOutput }: { agentOutput: string }) {
      // A tool-only turn has no assistant text to classify.
      if (!agentOutput.trim()) return { tripwireTriggered: false, outputInfo: null };
      try {
        const outputInfo = await runGuardrailClassifier(agentOutput, companyName);
        return { tripwireTriggered: outputInfo.moderationCategory !== 'NONE', outputInfo };
      } catch {
        // Triggering a correction here would retry the same broken guardrail.
        throw new GuardrailUnavailable(
          'The output guardrail failed. The session was disconnected.',
        );
      }
    },
  } as const;
}
