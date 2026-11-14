import Link from 'next/link';
import type { ManagementDataState, ManagementLineage } from '@/lib/domain';
import { unavailableReasonText, type MetricCopyLocale } from '@/lib/capture-metric-copy';
import { ManagementStateChip, managementSourceLabel } from './management-readiness';
import type { Copy } from './management-copy';

export function StateChip({ state, copy }: { state: ManagementDataState; copy: Copy }) {
  return <ManagementStateChip state={state} label={copy[state]} />;
}

export function Lineage({ value, copy, locale }: { value: ManagementLineage; copy: Copy; locale: MetricCopyLocale }) {
  return (
    <details className="text-xs text-text-3">
      <summary className="cursor-pointer list-none rounded-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">
        <span className="inline-flex items-center gap-2">
          <StateChip state={value.state} copy={copy} />
          <span>{copy.source}</span>
          <span>·</span>
          <span className={value.stale ? 'text-tone-attention-fg' : ''}>
            {value.stale ? copy.stale : copy.fresh}
          </span>
          {value.stale && value.freshnessAt ? (
            <>
              <span>·</span>
              <span className="text-tone-attention-fg">
                {copy.sourceUpdated}: {new Date(value.freshnessAt).toLocaleString(locale)}
              </span>
            </>
          ) : null}
        </span>
      </summary>
      <div className="mt-2 grid gap-1 border-t border-border-1 pt-2">
        <span>{value.freshnessAt ? new Date(value.freshnessAt).toLocaleString(locale) : copy.unavailable}</span>
        {value.sources.map((source) => (
          <Link key={source.code} href={source.drilldownHref} className="w-fit text-accent hover:underline">
            {managementSourceLabel(source, locale)}
          </Link>
        ))}
        {value.unavailableReasons.map((reason) => <span key={reason}>{unavailableReasonText(reason, locale) ?? reason}</span>)}
      </div>
    </details>
  );
}
