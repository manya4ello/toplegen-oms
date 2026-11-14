'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { OnboardingTask } from './onboarding-routes';

export function OnboardingTaskBanner({ task }: { task: OnboardingTask }) {
  const pathname = usePathname();

  // The app layout is preserved during client-side navigation. Hide the task
  // banner immediately after returning to the setup route instead of keeping
  // the settings page's previous step visible until a full refresh.
  if (pathname === '/app/setup' || pathname.startsWith('/app/setup/')) {
    return null;
  }

  return (
    <aside
      aria-label="Setup in progress"
      className="flex flex-col gap-3 border-b border-accent-border bg-accent-tint px-4 py-3 text-text-1 sm:flex-row sm:items-center sm:justify-between sm:px-6"
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold">Setup in progress · Step {task.step} of 4: {task.label}</p>
        <p className="mt-0.5 text-xs text-text-2">{task.description}</p>
      </div>
      <Link
        href={task.returnHref}
        className="shrink-0 rounded-input bg-accent px-3 py-2 text-center text-xs font-medium text-text-inverse transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
      >
        Return to setup
      </Link>
    </aside>
  );
}
