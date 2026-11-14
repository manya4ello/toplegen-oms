'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

interface Props {
  href: string;
  label: string;
}

export function ComplianceTabLink({ href, label }: Props) {
  const pathname = usePathname();
  const active = pathname === href || pathname.startsWith(href + '/');

  return (
    <Link
      href={href}
      className={`rounded-[10px] px-4 py-2 text-sm font-medium transition ${
        active
          ? 'bg-slate-950 text-white dark:bg-slate-100 dark:text-slate-950'
          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
      }`}
    >
      {label}
    </Link>
  );
}
