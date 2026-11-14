import type { InboxThreadMetrics } from '@/lib/domain';
import type { Dict } from '@/lib/i18n';

export function InboxMetrics({
  metrics,
  copy,
}: {
  metrics: InboxThreadMetrics;
  copy: Dict['pages']['inbox']['metrics'];
}) {
  const items = [
    { key: 'unread', value: metrics.unread, label: copy.unread, hint: copy.unreadHint },
    { key: 'untriaged', value: metrics.untriaged, label: copy.untriaged, hint: copy.untriagedHint },
    { key: 'action', value: metrics.actionRequired, label: copy.actionRequired, hint: copy.actionRequiredHint },
  ];
  return (
    <dl
      aria-label={copy.heading}
      className="grid min-w-0 grid-cols-3 gap-1 rounded-md border border-border-1 bg-surface-2 p-1"
    >
      {items.map((item) => (
        <div key={item.key} className="min-w-0 rounded px-1.5 py-1" title={item.hint}>
          <dt className="truncate text-[9.5px] text-text-3">{item.label}</dt>
          <dd className="text-[13px] font-semibold tabular-nums text-text-1">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
