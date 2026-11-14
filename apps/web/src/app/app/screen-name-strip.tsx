'use client';

import { usePathname } from 'next/navigation';
import { useLocale } from '@/components/providers';
import { navRouteLabel, screenTitleKeyFor } from './nav-routes';

export function ScreenNameStrip({ initialPathname }: { initialPathname: string }) {
  const pathname = usePathname();
  const { t } = useLocale();
  const labelKey = screenTitleKeyFor(pathname || initialPathname);

  if (!labelKey) return null;

  return (
    <div
      data-testid="screen-name-strip"
      className="flex h-8 shrink-0 items-center border-b border-border-1 bg-surface px-3 sm:px-6"
    >
      <p className="min-w-0 truncate text-start text-sm font-semibold leading-none text-text-1">
        {navRouteLabel(t, labelKey)}
      </p>
    </div>
  );
}
