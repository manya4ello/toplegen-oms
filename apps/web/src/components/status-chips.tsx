import Link from 'next/link';

interface StatusChipsProps {
  basePath: string;
  q?: string;
  current?: string;
  options: { value: string; label: string }[];
}

export function StatusChips({ basePath, q, current, options }: StatusChipsProps) {
  const makeHref = (value: string) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (value !== 'all') params.set('status', value);
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  const active = current ?? 'all';

  return (
    <div className="flex flex-wrap gap-1.5">
      <Link
        href={makeHref('all')}
        className={`rounded-full px-3 py-1 text-xs font-medium transition ${
          active === 'all'
            ? 'bg-slate-950 text-white'
            : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-950'
        }`}
      >
        All
      </Link>
      {options.map((opt) => (
        <Link
          key={opt.value}
          href={makeHref(opt.value)}
          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
            active === opt.value
              ? 'bg-slate-950 text-white'
              : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-950'
          }`}
        >
          {opt.label}
        </Link>
      ))}
    </div>
  );
}
