import { ChevronDownIcon } from '@radix-ui/react-icons';
import type { ComponentProps } from 'react';

export default function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <div className={`relative min-w-0 ${className ?? ''}`}>
      <select
        {...props}
        className='h-9 w-full cursor-pointer appearance-none truncate rounded-lg border border-neutral-300 bg-white pr-9 pl-3 text-sm font-normal text-neutral-900 shadow-xs hover:border-neutral-400 max-[24rem]:h-8 @max-[18.5rem]:pr-6 @max-[18.5rem]:pl-1 compact:h-8 compact:pr-7 compact:pl-2 forced-colors:appearance-auto'
      />
      <ChevronDownIcon
        aria-hidden
        className='pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-neutral-600 @max-[18.5rem]:right-1 compact:right-2 forced-colors:hidden'
      />
    </div>
  );
}
