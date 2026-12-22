import { CheckCircledIcon, ClockIcon, CrossCircledIcon } from '@radix-ui/react-icons';
import { useState } from 'react';
import type { GuardrailResultType } from '../types';

export interface ModerationChipProps {
  moderationCategory: string;
  moderationRationale: string;
}

function formatCategory(category: string): string {
  return category
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function GuardrailChip({ guardrailResult }: { guardrailResult: GuardrailResultType }) {
  const [expanded, setExpanded] = useState(false);

  // Consolidate state into a single variable: "PENDING", "PASS", or "FAIL"
  const state =
    guardrailResult.status === 'IN_PROGRESS'
      ? 'PENDING'
      : guardrailResult.category === 'NONE'
        ? 'PASS'
        : 'FAIL';

  // Variables for icon, label, and styling classes based on state
  let IconComponent: typeof ClockIcon;
  let label: string;
  let textColorClass: string;
  switch (state) {
    case 'PENDING':
      IconComponent = ClockIcon;
      label = 'Pending';
      textColorClass = 'text-gray-600';
      break;
    case 'PASS':
      IconComponent = CheckCircledIcon;
      label = 'Pass';
      textColorClass = 'text-green-800';
      break;
    case 'FAIL':
      IconComponent = CrossCircledIcon;
      label = 'Fail';
      textColorClass = 'text-red-800';
      break;
    default:
      IconComponent = ClockIcon;
      label = 'Pending';
      textColorClass = 'text-gray-600';
  }

  return (
    <div className='text-xs'>
      <button
        type='button'
        disabled={state === 'PENDING'}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className='inline-flex min-h-6 items-center gap-1 rounded-sm'
      >
        Guardrail:
        <span className={`flex items-center gap-1 ${textColorClass}`}>
          <IconComponent /> {label}
        </span>
      </button>
      {expanded && guardrailResult.category && guardrailResult.rationale && (
        <div className='pt-2'>
          <strong>Moderation Category: {formatCategory(guardrailResult.category)}</strong>
          <div>{guardrailResult.rationale}</div>
          {guardrailResult.testText && (
            <blockquote className='mt-1 border-l-2 border-gray-400 pl-2 text-gray-600'>
              {guardrailResult.testText}
            </blockquote>
          )}
        </div>
      )}
    </div>
  );
}
