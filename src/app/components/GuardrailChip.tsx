import { CrossCircledIcon } from '@radix-ui/react-icons';
import { useState } from 'react';
import type { GuardrailOutput } from '../types';

function formatCategory(category: string): string {
  return category
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function GuardrailChip({ guardrailResult }: { guardrailResult: GuardrailOutput }) {
  const [expanded, setExpanded] = useState(false);

  const { moderationCategory, moderationRationale, testText } = guardrailResult;

  // Only the SDK's guardrail_tripped event attaches a result to a message.
  return (
    <div className='text-xs'>
      <button
        type='button'
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className='inline-flex min-h-6 items-center gap-1 rounded-sm'
      >
        Guardrail:
        <span className='flex items-center gap-1 text-red-800'>
          <CrossCircledIcon /> Fail
        </span>
      </button>
      {expanded && moderationRationale && (
        <div className='pt-2'>
          <strong>Moderation Category: {formatCategory(moderationCategory)}</strong>
          <div>{moderationRationale}</div>
          {testText && (
            <blockquote className='mt-1 border-l-2 border-gray-400 pl-2 text-gray-600'>
              {testText}
            </blockquote>
          )}
        </div>
      )}
    </div>
  );
}
