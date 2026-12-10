'use client';
import Link from 'next/link';
import { useLocale } from '@/components/providers';
import type { PortalRfqDetail } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import { requestQuantityCopy } from '@/lib/request-quantity';

export function RfqDetail({ rfq }: { rfq: PortalRfqDetail }) {
  const { locale } = useLocale();
  const rfqStatuses: Record<string, string> = dict[locale].pages.rfqs.statuses;
  const quotationStatuses: Record<string, string> = dict[locale].pages.quotationDetail.quotationStatus;
  const text = { en: { back: 'My RFQs', received: 'Received', due: 'Target response', lines: 'Requested items', empty: 'No requested items.', quotes: 'Quotations', noQuotes: 'No quotation available yet.' },
    ru: { back: 'Мои запросы', received: 'Получен', due: 'Ожидаемый ответ', lines: 'Запрошенные позиции', empty: 'Позиций нет.', quotes: 'Котировки', noQuotes: 'Котировка пока недоступна.' },
    he: { back: 'הבקשות שלי', received: 'התקבל', due: 'מועד תשובה', lines: 'פריטים מבוקשים', empty: 'אין פריטים.', quotes: 'הצעות מחיר', noQuotes: 'אין הצעת מחיר זמינה עדיין.' } }[locale];
  const date = (value: string | null) => value ? new Date(value).toLocaleDateString(locale) : '—';
  return <section style={{ padding: '20px clamp(16px, 4vw, 28px)', color: 'var(--text-1)', maxWidth: 1100 }}>
    <Link href="/portal/rfqs" style={{ color: 'var(--accent)' }}>{text.back}</Link>
    <h1 style={{ fontSize: 22, overflowWrap: 'anywhere' }}>{rfq.rfqNo}</h1>
    <p>{rfqStatuses[rfq.status] ?? rfq.status}</p>
    <dl style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}>
      <div><dt>{text.received}</dt><dd style={{ margin: 0 }}>{date(rfq.receivedAt)}</dd></div>
      <div><dt>{text.due}</dt><dd style={{ margin: 0 }}>{date(rfq.targetResponseAt)}</dd></div>
    </dl>
    <h2 style={{ fontSize: 16 }}>{text.lines}</h2>
    {!rfq.lines.length ? <p>{text.empty}</p> : <ol style={{ paddingInlineStart: 24 }}>{rfq.lines.map(line => <li key={line.id} style={{ paddingBlock: 10, borderBottom: '1px solid var(--border-1)', overflowWrap: 'anywhere' }}>
      <span>{line.requestedText}</span><div dir="auto" style={{ marginTop: 4 }}>{line.quantity === null ? requestQuantityCopy[locale].unknown : `${line.quantity} ${line.uomCode}`}{line.requestedDueDate ? ` · ${date(line.requestedDueDate)}` : ''}</div>
    </li>)}</ol>}
    <h2 style={{ fontSize: 16 }}>{text.quotes}</h2>
    {!rfq.quotations.length ? <p>{text.noQuotes}</p> : <ul>{rfq.quotations.map(q => <li key={q.id}><Link style={{ color: 'var(--accent)' }} href={`/portal/quotations/${q.id}`}>{q.quotationNo}</Link> · {quotationStatuses[q.status] ?? q.status}</li>)}</ul>}
  </section>;
}
