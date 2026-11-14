import { renderToStaticMarkup } from 'react-dom/server';
import { dict, getDir } from '@/lib/i18n';
import type { QuotationDeliveryContext } from '@/lib/domain';
import {
  localizedDeliveryBlocker,
  localizedDeliveryError,
  QuotationDeliveryPanel,
} from './quotation-delivery-panel';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const generatedDocumentId = '40000000-0000-4000-8000-000000000001';

const baseContext = {
  quotation: { id: '10000000-0000-4000-8000-000000000001', quotationNo: 'Q-15', status: 'approved', deliveryState: 'not_sent', currentRevision: { revisionId: 'revision-2', revisionNo: 2, snapshotHash: 'hash', approvalRequired: true, approvalValid: true }, customerCompanyId: 'company-1', customerCompanyName: 'Customer' },
  recipients: [{ id: 'contact:30000000-0000-4000-8000-000000000001', sourceType: 'contact', sourceId: '30000000-0000-4000-8000-000000000001', email: 'buyer@example.com', displayName: 'Buyer', isRecommended: true }],
  senderIdentities: [{ id: 'smtp:ready', provider: 'smtp', fromEmail: 'sales@example.com', displayName: 'Sales', ready: true, reason: null }, { id: 'gmail:old', provider: 'gmail', fromEmail: 'old@example.com', displayName: null, ready: false, reason: 'Reconnect' }],
  generatedDocuments: [{ id: generatedDocumentId, title: 'Quotation PDF', language: 'en', sourceRevisionId: 'revision-2', sourceRevisionNo: 2, artifactSha256: 'hash', artifactSize: 100, sendStatus: 'created' }],
  deliveries: [], draft: { language: 'en', subject: 'Quotation Q-15', bodyText: 'Hello' }, actions: { canSend: true, canLookupProvider: false, canResolveUnknown: false }, blockers: [],
} satisfies QuotationDeliveryContext;

describe('QuotationDeliveryPanel', () => {
  it.each(['ru', 'en', 'he'] as const)('renders localized authoritative fields and RTL in %s', (locale) => {
    const copy = dict[locale].pages.quotationDetail.delivery;
    const html = renderToStaticMarkup(<QuotationDeliveryPanel context={baseContext} locale={locale} copy={copy} userId="sales-1" />);
    expect(html).toContain(`dir="${getDir(locale)}"`);
    expect(html).toContain('buyer@example.com');
    expect(html).toContain('sales@example.com');
    expect(html).toContain('old@example.com');
    expect(html).toContain(`<option value="" selected="">— ${copy.sender} —</option>`);
    expect(html).toContain('disabled=""');
    expect(html).toContain(copy.send);
    expect(html).not.toContain('type="email"');
    expect(html).not.toContain('type="file"');
  });

  it('names one next step when several blockers are true at once (FEAT-138)', () => {
    const copy = dict.en.pages.quotationDetail.delivery;
    const context: QuotationDeliveryContext = {
      ...baseContext,
      actions: { canSend: false, canLookupProvider: false, canResolveUnknown: false },
      blockers: [
        { code: 'RECIPIENT_NOT_AVAILABLE', message: 'No recipient' },
        { code: 'CURRENT_REVISION_PDF_REQUIRED', message: 'No PDF' },
        { code: 'CURRENT_REVISION_APPROVAL_REQUIRED', message: 'Not approved' },
        { code: 'QUOTATION_NOT_SENDABLE', message: 'Still a draft' },
      ],
    };
    const html = renderToStaticMarkup(
      <QuotationDeliveryPanel context={context} locale="en" copy={copy} userId="sales-1" />,
    );

    // The first step is called out; the rest are demoted, not hidden.
    for (const shown of [
      copy.blockedNext,
      copy.blockerNotSendable,
      copy.blockedRemaining,
      copy.blockerApproval,
      copy.blockerPdf,
      copy.blockerRecipient,
    ]) {
      expect(html).toContain(shown);
    }
    // The named step comes first, and the remaining ones follow in the order
    // they have to be worked through — approval, then PDF, then recipient.
    const positions = [
      copy.blockedNext,
      copy.blockerNotSendable,
      copy.blockedRemaining,
      copy.blockerApproval,
      copy.blockerPdf,
      copy.blockerRecipient,
    ].map((text) => html.indexOf(text));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('shows blockers and unknown recovery only when server actions allow it', () => {
    const copy = dict.en.pages.quotationDetail.delivery;
    const context: QuotationDeliveryContext = { ...baseContext, quotation: { ...baseContext.quotation, deliveryState: 'outcome_unknown' }, deliveries: [{ id: '50000000-0000-4000-8000-000000000001', status: 'outcome_unknown', revisionId: 'revision-2', revisionNo: 2, generatedDocumentId, recipientEmail: 'buyer@example.com', senderFromEmail: 'sales@example.com', subjectSnapshot: 'Quotation Q-15', rfcMessageId: '<id@example>', providerMessageId: null, failureCode: 'TIMEOUT', failureDetail: 'Provider response unknown', createdAt: '2026-07-14T08:00:00.000Z', updatedAt: '2026-07-14T08:01:00.000Z' }], actions: { canSend: false, canLookupProvider: true, canResolveUnknown: true }, blockers: [{ code: 'DELIVERY_OUTCOME_UNKNOWN', message: 'Resolve first' }] };
    const html = renderToStaticMarkup(<QuotationDeliveryPanel context={context} locale="en" copy={copy} userId="sales-1" />);
    expect(html).toContain(copy.unknownWarning);
    expect(html).toContain(copy.lookup);
    expect(html).toContain(copy.evidenceNote);
    expect(html).toContain(copy.blockerOutcomeUnknown);
    expect(html).toMatch(/<fieldset[^>]*disabled=""/);
  });

  it.each(['ru', 'en', 'he'] as const)(
    'renders completed delivery as a terminal success instead of a pre-send blocker in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.delivery;
      const context: QuotationDeliveryContext = {
        ...baseContext,
        quotation: {
          ...baseContext.quotation,
          status: 'sent',
          deliveryState: 'sent',
        },
        actions: { canSend: false, canLookupProvider: false, canResolveUnknown: false },
        blockers: [
          { code: 'QUOTATION_NOT_SENDABLE', message: 'Already sent' },
          { code: 'DELIVERY_IN_PROGRESS', message: 'Completed delivery exists' },
        ],
      };
      const html = renderToStaticMarkup(
        <QuotationDeliveryPanel context={context} locale={locale} copy={copy} userId="sales-1" />,
      );
      expect(html).toContain(copy.completedHeading);
      expect(html).toContain(copy.completedBody);
      expect(html).not.toContain(copy.blockedHeading);
      expect(html).not.toContain(copy.blockerNotSendable);
    },
  );

  it.each(['ru', 'he'] as const)(
    'maps server errors and blockers without leaking backend English in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.delivery;
      expect(
        localizedDeliveryError(
          {
            code: 'QUOTATION_REVISION_CHANGED',
            message: 'The revision changed on the server',
          },
          409,
          locale,
          copy,
        ),
      ).toBe(copy.revisionChanged);
      expect(
        localizedDeliveryError(
          { message: 'Backend English validation failure' },
          422,
          locale,
          copy,
        ),
      ).toBe(copy.actionFailed);
      expect(
        localizedDeliveryBlocker(
          {
            code: 'CURRENT_REVISION_PDF_REQUIRED',
            message: 'Generate the current PDF first',
          },
          locale,
          copy,
        ),
      ).toBe(copy.blockerPdf);
    },
  );

  it('uses only a safe raw fallback for an unknown English response', () => {
    const copy = dict.en.pages.quotationDetail.delivery;
    expect(
      localizedDeliveryError(
        { message: 'Provider maintenance window' },
        503,
        'en',
        copy,
      ),
    ).toBe('Provider maintenance window');
    expect(
      localizedDeliveryError(
        { message: '<script>alert(1)</script>' },
        503,
        'en',
        copy,
      ),
    ).toBe(copy.actionFailed);
  });

  it.each(['ru', 'en', 'he'] as const)('allows explicit break-glass manual recovery without fake provider lookup in %s', (locale) => {
    const copy = dict[locale].pages.quotationDetail.delivery;
    const context: QuotationDeliveryContext = {
      ...baseContext,
      quotation: { ...baseContext.quotation, deliveryState: 'outcome_unknown' },
      deliveries: [{ id: '50000000-0000-4000-8000-000000000001', status: 'outcome_unknown', revisionId: 'revision-2', revisionNo: 2, generatedDocumentId, recipientEmail: 'buyer@example.com', senderFromEmail: 'sales@example.com', subjectSnapshot: 'Quotation Q-15', rfcMessageId: '<id@example>', providerMessageId: null, failureCode: 'TIMEOUT', failureDetail: 'Provider response unknown', createdAt: '2026-07-14T08:00:00.000Z', updatedAt: '2026-07-14T08:01:00.000Z' }],
      actions: { canSend: false, canLookupProvider: false, canResolveUnknown: true },
      blockers: [{ code: 'DELIVERY_OUTCOME_UNKNOWN', message: 'Resolve first' }],
    };
    const html = renderToStaticMarkup(<QuotationDeliveryPanel context={context} locale={locale} copy={copy} userId="admin-1" />);
    expect(html).toContain(copy.manualOverrideWarning);
    expect(html).not.toContain(`>${copy.lookup}</button>`);
    expect(html).toContain(copy.evidenceNote);
    expect(html).not.toMatch(/<fieldset[^>]*disabled=""/);
    expect(html).not.toContain('border-s-2');
  });

  it.each(['ru', 'en', 'he'] as const)('renders an unknown delivery read-only and never renders the send form without recovery permission in %s', (locale) => {
    const copy = dict[locale].pages.quotationDetail.delivery;
    const context: QuotationDeliveryContext = {
      ...baseContext,
      quotation: { ...baseContext.quotation, deliveryState: 'outcome_unknown' },
      deliveries: [{ id: '50000000-0000-4000-8000-000000000001', status: 'outcome_unknown', revisionId: 'revision-2', revisionNo: 2, generatedDocumentId, recipientEmail: 'buyer@example.com', senderFromEmail: 'sales@example.com', subjectSnapshot: 'Quotation Q-15', rfcMessageId: '<id@example>', providerMessageId: null, failureCode: 'TIMEOUT', failureDetail: 'Provider response unknown', createdAt: '2026-07-14T08:00:00.000Z', updatedAt: '2026-07-14T08:01:00.000Z' }],
      actions: { canSend: false, canLookupProvider: false, canResolveUnknown: false },
      blockers: [{ code: 'DELIVERY_OUTCOME_UNKNOWN', message: 'Resolve first' }],
    };
    const html = renderToStaticMarkup(<QuotationDeliveryPanel context={context} locale={locale} copy={copy} userId="viewer-1" />);
    expect(html).toContain(copy.outcomeUnknown);
    expect(html).toContain(copy.noRecoveryPermission);
    expect(html).not.toContain('<form');
    expect(html).not.toContain(`>${copy.send}</button>`);
    expect(html).not.toContain(`>${copy.lookup}</button>`);
    expect(html).not.toContain(copy.evidenceNote);
  });
});
