import Link from 'next/link';
import type { CSSProperties } from 'react';
import type { AlertListItem, ControlledWorkItem } from '@/lib/domain';
import { Pill, AgingBadge, type Tone } from '@/components/pill';

function controlledEntityLabel(item: ControlledWorkItem): string | null {
  return item.salesOrderNo ?? item.rfqNo ?? item.quotationNo ?? item.purchaseOrderNo ??
    item.shipmentNo ?? item.claimNo ?? item.companyName;
}

function dominantToneFor(items: ControlledWorkItem[]): Tone {
  if (items.some((item) => item.isOverdue)) return 'critical';
  if (items.some((item) => item.isException || item.priority === 'high')) return 'attention';
  return 'info';
}

export function priorityToTone(item: ControlledWorkItem): Tone {
  if (item.isOverdue) return 'critical';
  if (item.isException || item.priority === 'high') return 'attention';
  return item.status === 'waiting' ? 'info' : 'neutral';
}

export function alertSeverityToTone(sev: AlertListItem['severity']): Tone {
  return sev === 'critical' ? 'critical' : sev === 'attention' ? 'attention' : 'info';
}

const surfaceStyle: CSSProperties = {
  background: 'var(--bg-surface)',
  border: '1px solid var(--border-1)',
};

export function KpiCard({
  label,
  value,
  tone,
  href,
  sub,
  hint,
}: {
  label: string;
  value: number | string;
  tone: Tone;
  href: string;
  sub?: string;
  hint?: string;
}) {
  const hintSlug = href.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
  const hintId = hint
    ? `dashboard-kpi-hint-${hintSlug}`
    : undefined;

  return (
    <Link
      href={href}
      aria-describedby={hintId}
      className="group flex flex-col gap-1 rounded-lg p-4 transition hover:opacity-90"
      style={{
        ...surfaceStyle,
        borderTop: `2px solid var(--tone-${tone}-fg)`,
      }}
    >
      <p className="font-mono text-[10px] uppercase tracking-[0.16em]" style={{ color: 'var(--text-3)' }}>
        {label}
      </p>
      <p
        className="tnum text-2xl font-semibold tracking-tight"
        style={{ color: tone === 'neutral' ? 'var(--text-1)' : `var(--tone-${tone}-fg)` }}
      >
        {value}
      </p>
      {sub && (
        <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>{sub}</p>
      )}
      {hint && (
        <p id={hintId} className="text-[11px] leading-4" style={{ color: 'var(--text-2)' }}>
          {hint}
        </p>
      )}
    </Link>
  );
}

export function AttentionSection({
  title,
  items,
  total,
  moreLabel,
}: {
  title: string;
  items: ControlledWorkItem[];
  total: number;
  moreLabel: string;
}) {
  const visible = items.slice(0, 4);
  const tone = dominantToneFor(items);
  return (
    <details
      open
      className="overflow-hidden rounded-lg"
      style={surfaceStyle}
    >
      <summary
        className="flex h-10 cursor-pointer items-center gap-2 px-4 list-none [&::-webkit-details-marker]:hidden"
        style={{ borderBottom: '1px solid var(--border-1)' }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          className="transition-transform [details[open]>summary>&]:rotate-90" style={{ color: 'var(--text-3)' }}>
          <path d="M9 6l6 6-6 6" />
        </svg>
        <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>{title}</span>
        <Pill tone={tone} size="sm">{total}</Pill>
      </summary>
      <ul>
        {visible.map((it, idx) => (
          <li
            key={it.id}
            style={{ borderTop: idx === 0 ? 'none' : '1px solid var(--border-1)' }}
          >
            <Link
              href={`/app/my-tasks/${it.id}`}
              className="flex items-center gap-3 px-4 py-2.5 text-[13px] transition hover:opacity-80"
            >
              {controlledEntityLabel(it) && (
                <span className="mono shrink-0 text-[11px]" style={{ color: 'var(--text-3)' }}>
                  {controlledEntityLabel(it)}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate" style={{ color: 'var(--text-1)' }}>{it.title}</span>
              {it.nextAction && (
                <span className="hidden min-w-0 shrink truncate text-[11px] md:inline" style={{ color: 'var(--text-3)' }}>
                  {it.nextAction}
                </span>
              )}
              {it.isOverdue && it.dueDate ? (
                <AgingBadge days={daysSince(it.dueDate)} compact />
              ) : (
                <Pill tone={priorityToTone(it)} size="sm">{it.status}</Pill>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {total > visible.length && (
        <div className="border-t px-4 py-2 text-end text-[11px]" style={{ borderColor: 'var(--border-1)', color: 'var(--text-3)' }}>
          {moreLabel.replace('{count}', String(total - visible.length))}
        </div>
      )}
    </details>
  );
}

export function Card({
  title,
  viewAll,
  children,
}: {
  title: string;
  viewAll?: { href: string; label: string };
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg" style={surfaceStyle}>
      <header className="flex h-9 items-center justify-between px-3" style={{ borderBottom: '1px solid var(--border-1)' }}>
        <h3 className="text-[12px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-2)' }}>{title}</h3>
        {viewAll && (
          <Link href={viewAll.href} className="text-[11px] font-medium" style={{ color: 'var(--accent)' }}>
            {viewAll.label}
          </Link>
        )}
      </header>
      <div>{children}</div>
    </section>
  );
}

export function EmptyRow({ label }: { label: string }) {
  return (
    <p className="px-4 py-6 text-center text-[12px]" style={{ color: 'var(--text-3)' }}>{label}</p>
  );
}

export function EmptyAttention({ label }: { label: string }) {
  return (
    <div
      className="rounded-lg px-6 py-10 text-center text-[13px]"
      style={{ ...surfaceStyle, color: 'var(--tone-success-fg)' }}
    >
      ✓ {label}
    </div>
  );
}

/**
 * What a failed dashboard block means. 403/404: the role cannot see it, so an
 * empty block is true. 401 and non-API errors go to the normal handlers. Any
 * other status is a failed load that must not pass for zeros.
 */
export function dashboardLoadOutcome(error: unknown): 'hidden' | 'failed' | 'rethrow' {
  const status = (error as { status?: unknown } | null)?.status;
  if (!(error instanceof Error) || typeof status !== 'number' || status === 401) return 'rethrow';
  return status === 403 || status === 404 ? 'hidden' : 'failed';
}

export function PartialLoadNotice({ label }: { label: string }) {
  return (
    <p role="alert" className="rounded-lg px-4 py-3 text-[13px]" style={{ ...surfaceStyle, color: 'var(--tone-critical-fg)' }}>
      {label}
    </p>
  );
}

export function severityRank(s: AlertListItem['severity']) {
  return s === 'critical' ? 0 : s === 'attention' ? 1 : 2;
}

function daysSince(iso: string) {
  const d = Date.parse(iso + 'T00:00:00.000Z');
  if (Number.isNaN(d)) return 0;
  return Math.max(0, Math.floor((Date.now() - d) / (1000 * 60 * 60 * 24)));
}
