import type { InboxThreadWorkspace } from '@/lib/domain';
import { humanize, INBOX_SOURCE_LABEL, INBOX_THREAD_STATUS_LABEL } from '@/lib/labels';
import { StatusBadge } from '@/components/status-badge';
import { EntityLinkPanel } from '../[threadId]/entity-link-panel';
import { CompanyLinkSearch } from '../[threadId]/company-link-search';
import { ParseSupplierOfferButton } from '../[threadId]/parse-supplier-offer-button';
import type { Dict, Locale } from '@/lib/i18n';

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <p
      className="font-mono text-[10px] uppercase tracking-[0.18em]"
      style={{ color: 'var(--text-3)' }}
    >
      {children}
    </p>
  );
}

export function SideRail({ workspace, offerReviewCopy, locale, canReviewSupplierOffers, outcomePanel }: { workspace: InboxThreadWorkspace; offerReviewCopy: Dict['pages']['inbox']['supplierOfferReview']; locale: Locale; canReviewSupplierOffers: boolean; outcomePanel?: React.ReactNode }) {
  const t = workspace.thread;
  return (
    <aside
      className="flex h-full flex-col gap-4 overflow-y-auto px-4 py-4"
      style={{
        background: 'var(--bg-surface)',
        borderInlineStart: '1px solid var(--border-1)',
      }}
    >
      {outcomePanel}
      <section id="inbox-side-rail-link-section" className="space-y-2">
        <SectionHeader>Linked entity</SectionHeader>
        <EntityLinkPanel
          threadId={t.id}
          linkedEntityType={t.linkedEntityType ?? null}
          linkedEntityId={t.linkedEntityId ?? null}
          linkedEntityRef={t.linkedEntityRef ?? null}
          linkedRfqId={workspace.linkedRfqId ?? null}
        />
      </section>

      <section className="space-y-2">
        <SectionHeader>Account</SectionHeader>
        <CompanyLinkSearch
          threadId={t.id}
          linkedCompanyName={t.companyName}
          suggestedCompanyName={t.suggestedCompanyName}
        />
      </section>

      <section className="space-y-2">
        <SectionHeader>Thread</SectionHeader>
        <div
          className="rounded-md border p-3"
          style={{ borderColor: 'var(--border-1)', background: 'var(--bg-surface-2)' }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge value={t.status} labelMap={INBOX_THREAD_STATUS_LABEL} />
            <StatusBadge value={t.sourceType} labelMap={INBOX_SOURCE_LABEL} />
            {t.intakeType && t.intakeType !== 'other' && (
              <span
                className="rounded-full px-2 py-0.5 text-[10.5px] font-medium"
                style={{
                  background: 'var(--tone-warning-bg)',
                  color: 'var(--tone-warning-fg)',
                }}
              >
                {t.intakeType === 'rfq' ? 'RFQ' :
                 t.intakeType === 'complaint' ? 'Complaint' :
                 t.intakeType === 'payment_inquiry' ? 'Payment' :
                 'Question'}
              </span>
            )}
          </div>
          <dl
            className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11.5px]"
            style={{ color: 'var(--text-2)' }}
          >
            <dt style={{ color: 'var(--text-3)' }}>Received</dt>
            <dd>{new Date(t.receivedAt).toLocaleString('en-GB')}</dd>
            <dt style={{ color: 'var(--text-3)' }}>Risk</dt>
            <dd>{humanize(t.riskLevel)}</dd>
            {t.contactName && (
              <>
                <dt style={{ color: 'var(--text-3)' }}>Contact</dt>
                <dd>{t.contactName}</dd>
              </>
            )}
            {t.assignedUser && (
              <>
                <dt style={{ color: 'var(--text-3)' }}>Owner</dt>
                <dd>{t.assignedUser}</dd>
              </>
            )}
          </dl>
        </div>
      </section>

      {canReviewSupplierOffers && t.sourceType.toLowerCase().includes('email') ? <section className="space-y-2">
        <SectionHeader>AI extraction</SectionHeader>
        <div
          className="rounded-md border border-dashed p-3 text-[11.5px]"
          style={{
            borderColor: 'var(--border-1)',
            background: 'var(--bg-surface-2)',
            color: 'var(--text-3)',
          }}
        >
          SKU / quantity / target-price extraction will appear here once
          FEAT-066 ships. Use “Parse supplier offer” below to trigger the
          existing parser pipeline.
        </div>
        <ParseSupplierOfferButton threadId={t.id} copy={offerReviewCopy} locale={locale} />
      </section> : null}
    </aside>
  );
}
