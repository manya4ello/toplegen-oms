import { requestQuantityCopy } from '@/lib/request-quantity';
import Link from 'next/link';
import type { QuotationRevision, RfqLine } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';
import { compareRfqQuotationLines } from './rfq-quotation-comparison';

type Copy = Dict['pages']['rfqDetail']['comparison'];

interface Props {
  rfqLines: RfqLine[];
  quotationId: string;
  quotationNo: string;
  revision: QuotationRevision | null;
  locale: Locale;
  copy: Copy;
}

export function RfqQuotationComparisonView({
  rfqLines,
  quotationId,
  quotationNo,
  revision,
  locale,
  copy,
}: Props) {
  const dateLocale = locale === 'ru' ? 'ru-RU' : locale === 'he' ? 'he-IL' : 'en-GB';
  const sentRevision = revision?.status === 'sent' && revision.sentAt ? revision : null;
  const comparisons = sentRevision
    ? compareRfqQuotationLines(rfqLines, sentRevision.lines)
    : [];
  const quotedLinesById = new Map(sentRevision?.lines.map((line) => [line.id, line]) ?? []);

  return (
    <section
      className="overflow-hidden rounded-card border"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--border-1)' }}>
        <div>
          <h2 className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>{copy.title}</h2>
          {sentRevision && (
            <p className="mt-1 text-[12px]" style={{ color: 'var(--text-2)' }}>
              {copy.sentRevision.replace('{number}', String(sentRevision.revisionNo))}
              {' · '}
              {copy.sentAt.replace('{date}', new Date(sentRevision.sentAt!).toLocaleString(dateLocale))}
            </p>
          )}
        </div>
        <Link
          href={`/app/quotations/${quotationId}`}
          className="text-[12px] font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          style={{ color: 'var(--accent)' }}
        >
          {copy.openQuotation} {quotationNo}
        </Link>
      </div>

      {!sentRevision ? (
        <p className="px-4 py-5 text-[13px]" style={{ color: 'var(--text-2)' }}>
          {copy.noSentRevision}
        </p>
      ) : (
        <>
          {comparisons.some((line) => line.coverage === 'unknown') && (
            <p className="border-b px-4 py-3 text-[12px]" style={{ borderColor: 'var(--border-1)', color: 'var(--tone-attention-fg)' }}>
              {copy.unknownHint}
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-[13px]">
              <thead className="text-[11px] font-semibold uppercase" style={{ background: 'var(--bg-surface-2)', color: 'var(--text-2)' }}>
                <tr>
                  <th scope="col" className="border-b px-3 py-2 text-start" style={{ borderColor: 'var(--border-1)' }}>{copy.rfqLine}</th>
                  <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>{copy.rfqQuantity}</th>
                  <th scope="col" className="border-b px-3 py-2 text-start" style={{ borderColor: 'var(--border-1)' }}>{copy.quoteResult}</th>
                  <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>{copy.quoteQuantity}</th>
                  <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>{copy.quoteAmount}</th>
                </tr>
              </thead>
              <tbody>
                {rfqLines.map((rfqLine, index) => {
                  const comparison = comparisons[index];
                  const quoteLines = comparison?.quotationLineIds
                    .map((id) => quotedLinesById.get(id))
                    .filter((line) => line !== undefined) ?? [];
                  const label = comparison?.coverage === 'quoted_in_revision'
                    ? copy.quoted
                    : comparison?.coverage === 'not_in_revision'
                      ? copy.notQuoted
                      : copy.unknown;
                  return (
                    <tr key={rfqLine.id} className="border-b last:border-b-0 align-top" style={{ borderColor: 'var(--border-1)' }}>
                      <td className="px-3 py-2.5 font-medium" style={{ color: 'var(--text-1)' }}>{rfqLine.requestedText}</td>
                      <td className="tnum whitespace-nowrap px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>{rfqLine.quantity === null ? requestQuantityCopy[locale].unknown : `${rfqLine.quantity} ${rfqLine.uom}`}</td>
                      <td className="px-3 py-2.5" style={{ color: comparison?.coverage === 'unknown' ? 'var(--tone-attention-fg)' : 'var(--text-2)' }}>{label}</td>
                      <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>{quoteLines.length ? quoteLines.map((line) => line.quantity === null ? requestQuantityCopy[locale].unknown : `${line.quantity} ${line.uom}`).join(' + ') : '—'}</td>
                      <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>{quoteLines.length ? quoteLines.map((line) => line.lineTotal).join(' + ') : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
