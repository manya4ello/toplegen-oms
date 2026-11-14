/**
 * AgingBar — receivables aging visualization. Stacked horizontal segments
 * (one per bucket, width proportional to amount), with a legend below
 * showing colored dot + bucket label per segment.
 *
 * Tokens: each bucket renders as `var(--tone-${tone}-fg)` solid bar.
 * Empty bar (zero amounts everywhere) collapses to neutral background.
 *
 * Used in Customer Portal Balance card (handoff Brief 7) and AR aging
 * snapshots in tenant workspace finance views.
 */

export type AgingTone = 'success' | 'attention' | 'warning' | 'critical' | 'neutral';

export interface AgingBucket {
  label: string;
  amount: number;
  tone: AgingTone;
}

interface AgingBarProps {
  buckets: AgingBucket[];
}

export function AgingBar({ buckets }: AgingBarProps) {
  const total = buckets.reduce((sum, b) => sum + b.amount, 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div
        style={{
          display: 'flex',
          height: 8,
          borderRadius: 4,
          overflow: 'hidden',
          background: 'var(--bg-active)',
        }}
      >
        {total > 0
          ? buckets.map((b, i) => (
              <div
                key={i}
                style={{
                  width: `${(b.amount / total) * 100}%`,
                  background: `var(--tone-${b.tone}-fg)`,
                }}
                title={`${b.label}: ${b.amount}`}
              />
            ))
          : null}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 11,
          color: 'var(--text-3)',
        }}
      >
        {buckets.map((b, i) => (
          <span key={i} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 99,
                background: `var(--tone-${b.tone}-fg)`,
              }}
            />
            <span>{b.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
