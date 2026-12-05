/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { DocumentChain } from '@/components/document-chain';
import { Providers } from '@/components/providers';
import type { QuotationPricingPreview } from '@/lib/domain';
import { dict, type Locale } from '@/lib/i18n';
import { ConvertToOrderButton } from './convert-to-order-button';
import { QuotationLegalStatusForm } from './document-status-form';
import {
  formatQuotationDate,
  formatQuotationMoney,
  formatQuotationNumber,
  localizedQuotationCustomerMessage,
  localizedQuotationTimelineLabel,
  quotationApprovalPolicyCopy,
  quotationPageCapabilities,
} from './quotation-page-localization';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
}));

const proof = { revisionId: 'r1', revisionNo: 1, revisionSnapshotHash: 'a'.repeat(64) };

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('what the quotation page lets each role change', () => {
  const nothing = {
    canManageQuotation: false, canDeliverQuotation: false, canGenerateDocuments: false,
    canMarkDocumentsSent: false, canEditLinkedDocuments: false, canConvertToOrder: false,
  };

  it.each([
    ['viewer', ['quotation.read'], nothing],
    ['approver without manage', ['quotation.read', 'quotation.approve'], nothing],
    ['email sender without manage', ['quotation.read', 'email.send'], nothing],
    ['manager', ['quotation.read', 'quotation.manage'], { ...nothing, canManageQuotation: true, canGenerateDocuments: true, canEditLinkedDocuments: true }],
    ['sales-order manager who can read the quotation', ['quotation.read', 'sales_order.manage'], { ...nothing, canConvertToOrder: true }],
    ['sales-order manager who cannot read the quotation', ['sales_order.manage'], nothing],
    ['manager who can also email', ['quotation.manage', 'email.send'], { ...nothing, canManageQuotation: true, canGenerateDocuments: true, canEditLinkedDocuments: true, canDeliverQuotation: true }],
    ['everything granted: documents are still never marked sent from this page', ['quotation.read', 'quotation.manage', 'email.send', 'sales_order.manage'], { ...nothing, canManageQuotation: true, canGenerateDocuments: true, canEditLinkedDocuments: true, canDeliverQuotation: true, canConvertToOrder: true }],
  ] as const)('%s', (_role, permissions, expected) => {
    expect(quotationPageCapabilities([...permissions])).toMatchObject(expected);
  });

  it('shows the linked sales order and RFQ only to a reader of each', () => {
    expect(quotationPageCapabilities(['sales_order.read'])).toMatchObject({ canReadSalesOrder: true, canReadRfq: false });
    expect(quotationPageCapabilities(['rfq.read'])).toMatchObject({ canReadSalesOrder: false, canReadRfq: true });
  });

  it.each([
    ['viewer', ['quotation.read']],
    ['approver without manage', ['quotation.read', 'quotation.approve']],
  ] as const)('%s: no convert button and no status-change controls', (_role, permissions) => {
    const capabilities = quotationPageCapabilities([...permissions]);
    const copy = dict.en.pages.quotationDetail;
    const { container } = render(
      <Providers initialLocale="en">
        <ConvertToOrderButton quotationId="quotation-1" actorScope="actor" canConvert={capabilities.canConvertToOrder} copy={copy.convertOrder} />
        <QuotationLegalStatusForm
          quotationId="quotation-1" revision={proof} actorScope="actor" currentStatus={{ documentStatusLegal: 'draft' }}
          canEdit={capabilities.canManageQuotation} locale="en" copy={copy.documentStatus}
        />
      </Providers>,
    );

    expect(screen.getByText(copy.documentStatus.legalHeading)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /accepted revision/i })).toBeNull();
    expect(screen.queryByLabelText(copy.documentStatus.moveTo)).toBeNull();
    expect(container.querySelectorAll('select')).toHaveLength(0);
  });

  it('a manager is offered the next legal status, and the Hebrew form reads right to left', () => {
    const copy = dict.he.pages.quotationDetail;
    const { container } = render(
      <Providers initialLocale="he">
        <QuotationLegalStatusForm
          quotationId="quotation-1" revision={proof} actorScope="actor" currentStatus={{ documentStatusLegal: 'draft' }}
          canEdit locale="he" copy={copy.documentStatus}
        />
      </Providers>,
    );

    expect(screen.getByLabelText(copy.documentStatus.moveTo)).toBeTruthy();
    expect(container.querySelector('article')?.getAttribute('dir')).toBe('rtl');
  });

  it.each([
    ['ru', 'Проверить принятую редакцию', 'Подтвердить создание заказа'],
    ['en', 'Review accepted revision', 'Confirm order creation'],
    ['he', 'סקירת הגרסה שאושרה', 'אישור יצירת הזמנה'],
  ] as const)('%s: converting starts with reviewing the accepted revision, and confirming is not offered yet', (locale, review, confirm) => {
    render(
      <Providers initialLocale={locale}>
        <ConvertToOrderButton quotationId="quotation-1" actorScope="actor" canConvert copy={dict[locale].pages.quotationDetail.convertOrder} />
      </Providers>,
    );

    expect(screen.getByRole('button', { name: review })).toBeTruthy();
    expect(screen.queryByRole('button', { name: confirm })).toBeNull();
  });
});

describe('approval policy shown on the page is derived from the numbers, not from backend text', () => {
  const preview = (over: Partial<QuotationPricingPreview>): QuotationPricingPreview => ({
    subtotal: 'USD 100.00', totalAmount: 'USD 100.00', vat: { basis: 'undetermined', ruleId: null, label: '', ratePct: 0, resolvedAt: '2026-07-14T08:00:00.000Z' },
    vatAmount: 'USD 0.00', grandTotal: 'USD 100.00', watchLinesCount: 0, thinLinesCount: 0, approvalRequired: true,
    approvalReason: 'Backend English must not be rendered', recommendedAction: 'Backend English must not be rendered', lines: [],
    ...over,
  });

  it.each(['ru', 'he'] as const)('%s: states every reason that applies and never repeats the backend English', (locale) => {
    const copy = dict[locale].pages.quotationDetail;
    const policy = quotationApprovalPolicyCopy(preview({ thinLinesCount: 1, watchLinesCount: 2, totalAmount: 'USD 1,200.00' }), copy);

    expect(policy.reasons).toEqual([copy.approvalReasonThin, copy.approvalReasonWatch, copy.approvalReasonTotal]);
    expect(policy.recommendation).toBe(copy.approvalRecommendationRequest);
    expect(`${policy.reasons.join(' ')} ${policy.recommendation}`).not.toContain('Backend English');
  });

  it.each([
    ['one thin line', { thinLinesCount: 1 }, ['approvalReasonThin']],
    ['one watch line is not enough', { watchLinesCount: 1 }, ['approvalPolicyRequired']],
    ['two watch lines', { watchLinesCount: 2 }, ['approvalReasonWatch']],
    ['a total just under 1000', { totalAmount: 'USD 999.99' }, ['approvalPolicyRequired']],
    ['a total of exactly 1000', { totalAmount: 'USD 1000.00' }, ['approvalReasonTotal']],
    ['a total with a thousands separator', { totalAmount: 'USD 1,500.00' }, ['approvalReasonTotal']],
    ['no particular reason', {}, ['approvalPolicyRequired']],
  ] as const)('approval is required for %s', (_name, over, keys) => {
    const copy = dict.en.pages.quotationDetail;

    expect(quotationApprovalPolicyCopy(preview(over), copy).reasons).toEqual(keys.map((key) => copy[key]));
  });

  it('says it can go out directly when approval is not required', () => {
    const copy = dict.en.pages.quotationDetail;

    expect(quotationApprovalPolicyCopy(preview({ approvalRequired: false, thinLinesCount: 3 }), copy)).toEqual({
      reasons: [copy.approvalReasonWithin],
      recommendation: copy.approvalRecommendationDirect,
    });
  });
});

describe('timeline labels from the backend are translated by pattern', () => {
  const copy = dict.ru.pages.quotationDetail;
  const t = copy.timelineCopy;

  it.each([
    ['Quotation created', t.quotationCreated],
    ['Quotation created from RFQ', t.quotationCreatedFromRfq],
    ['Quotation accepted by customer', t.quotationAccepted],
    ['Revision 2 created', t.revisionCreated.replace('{revision}', '2')],
    ['Revision 12 sent to customer', t.revisionSent.replace('{revision}', '12')],
    ['Revision 3 delivered to customer', t.revisionDelivered.replace('{revision}', '3')],
    ['Converted to sales order SO-77', t.convertedToOrder.replace('{number}', 'SO-77')],
    ['Pricing recalculated for revision 4', t.pricingRecalculated.replace('{revision}', '4')],
    ['Rows updated on revision 5', t.rowsUpdated.replace('{revision}', '5')],
    ['Rows updated on revision 5 (3 rows)', t.rowsUpdated.replace('{revision}', '5')],
    ['Validity updated to 2026-12-31', t.validityUpdated.replace('{date}', '2026-12-31')],
  ])('%s', (label, expected) => {
    expect(localizedQuotationTimelineLabel(label, copy)).toBe(expected);
  });

  it.each([
    'Revision created',
    'Revision 2 created extra',
    'Revision two sent to customer',
    'Revision delivered to customer',
    'Converted to sales order ',
    'Pricing recalculated for revision two',
    'Rows updated on revision two',
    'Validity updated to ',
    'Something the backend added later',
  ])('leaves the label %j as it is', (label) => {
    expect(localizedQuotationTimelineLabel(label, copy)).toBe(label);
  });

  it('translates the one known customer message and leaves a customer\u2019s own text alone', () => {
    expect(localizedQuotationCustomerMessage('Prepare commercial text and confirm validity before send.', copy)).toBe(copy.prepareCommercialText);
    expect(localizedQuotationCustomerMessage('Please call me tomorrow.', copy)).toBe('Please call me tomorrow.');
  });
});

describe('money, numbers and dates follow the reader language', () => {
  it.each([
    ['en', /^USD\s1,200\.00$/],
    ['ru', /^1\s200,00\sUSD$/],
    ['he', /1,200\.00\s\u200f?USD/],
  ] as const)('%s: USD 1200.00 is written in that language\u2019s convention', (locale, expected) => {
    expect(formatQuotationMoney('USD 1200.00', locale)).toMatch(expected);
  });

  it.each(['about 1200', 'USD abc', '1200 USD', ''])('leaves %j as the backend wrote it', (value) => {
    expect(formatQuotationMoney(value, 'ru')).toBe(value);
  });

  it('formats numbers with the locale\u2019s separators and the requested decimals', () => {
    expect(formatQuotationNumber(1234.567, 'en')).toBe('1,234.57');
    expect(formatQuotationNumber(1234.567, 'en', 0)).toBe('1,235');
    expect(formatQuotationNumber(1234.5, 'ru')).toMatch(/^1\s234,5$/);
  });

  it.each([
    ['en', /^14 Jul 2026/],
    ['ru', /^14 июл\. 2026/],
    ['he', /^14 ביולי 2026/],
  ] as const)('%s: dates are written in that language, with the time only when asked', (locale, expected) => {
    const value = '2026-07-14T12:00:00.000Z';

    expect(formatQuotationDate(value, locale)).toMatch(expected);
    expect(formatQuotationDate(value, locale)).not.toMatch(/\d:\d\d/);
    expect(formatQuotationDate(value, locale, true)).toMatch(/\d{1,2}:\d\d/);
  });
});

describe('linked documents in the chain', () => {
  it.each(['ru', 'he'] as const)('%s: RFQ and order statuses are translated, never the raw code or the English fallback', (locale: Locale) => {
    const copy = dict[locale].pages.quotationDetail;
    const { container } = render(
      <DocumentChain
        nodes={[
          { type: 'rfq', no: 'RFQ-15', status: 'under_review', state: 'completed' },
          { type: 'sales_order', no: 'SO-15', status: 'completed', state: 'current' },
        ]}
        dir={locale === 'he' ? 'rtl' : 'ltr'}
        statusLabels={copy.chainStatus}
      />,
    );

    expect(screen.getByText(copy.chainStatus.under_review)).toBeTruthy();
    expect(screen.getByText(copy.chainStatus.completed)).toBeTruthy();
    expect(container.textContent).not.toMatch(/under review|under_review|completed/);
  });
});
