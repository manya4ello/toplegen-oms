/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AI_DRAFT_COPY } from '@/components/ai-email-draft-copy';
import { dict } from '@/lib/i18n';
import type { QuotationDeliveryContext } from '@/lib/domain';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { QuotationDeliveryPanel } from './quotation-delivery-panel';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
// The AI controls read the interface language from the provider context.
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

// jsdom has no AbortSignal.timeout, which the draft request uses.
Object.defineProperty(AbortSignal, 'timeout', { configurable: true, value: () => new AbortController().signal });
const user = userEvent.setup({ delay: null });

const generatedDocumentId = '40000000-0000-4000-8000-000000000001';

const baseContext = {
  quotation: { id: '10000000-0000-4000-8000-000000000001', quotationNo: 'Q-15', status: 'approved', deliveryState: 'not_sent', currentRevision: { revisionId: 'revision-2', revisionNo: 2, snapshotHash: 'hash', approvalRequired: true, approvalValid: true }, customerCompanyId: 'company-1', customerCompanyName: 'Customer' },
  recipients: [{ id: 'contact:30000000-0000-4000-8000-000000000001', sourceType: 'contact', sourceId: '30000000-0000-4000-8000-000000000001', email: 'buyer@example.com', displayName: 'Buyer', isRecommended: true }],
  senderIdentities: [{ id: 'smtp:ready', provider: 'smtp', fromEmail: 'sales@example.com', displayName: 'Sales', ready: true, reason: null }, { id: 'gmail:old', provider: 'gmail', fromEmail: 'old@example.com', displayName: null, ready: false, reason: 'Reconnect' }],
  generatedDocuments: [{ id: generatedDocumentId, title: 'Quotation PDF', language: 'en', sourceRevisionId: 'revision-2', sourceRevisionNo: 2, artifactSha256: 'hash', artifactSize: 100, sendStatus: 'created' }],
  deliveries: [], draft: { language: 'en', subject: 'Quotation Q-15', bodyText: 'Hello' }, actions: { canSend: true, canLookupProvider: false, canResolveUnknown: false }, blockers: [],
} satisfies QuotationDeliveryContext;

const source = {
  entityType: 'quotation',
  entityId: baseContext.quotation.id,
  revisionId: baseContext.quotation.currentRevision.revisionId,
  revisionNo: baseContext.quotation.currentRevision.revisionNo,
  revisionSnapshotHash: baseContext.quotation.currentRevision.snapshotHash,
};
const draft = {
  subject: 'Drafted subject', body: 'Drafted body', threadId: '11111111-1111-4111-8111-111111111111', contextTruncated: false, estimatedCostUsd: null,
  source: { ...source, fingerprint: 'a'.repeat(64) },
};

describe('AI draft inside the quotation delivery form', () => {
  const c = AI_DRAFT_COPY.en;
  const copy = dict.en.pages.quotationDetail.delivery;
  const originalFetch = global.fetch;
  let drafts: Array<Record<string, unknown>>;

  beforeEach(() => {
    drafts = [];
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== '/api/communication/ai-email-draft') throw new Error(`unexpected request ${url}`);
      drafts.push(JSON.parse(String(init?.body)));
      return jsonResponse(draft, 201);
    }) as never;
    render(<QuotationDeliveryPanel context={baseContext} locale="en" copy={copy} userId="sales-1" />);
  });
  afterEach(() => {
    global.fetch = originalFetch;
  });

  const create = () => screen.getByRole('button', { name: c.generate }) as HTMLButtonElement;
  const message = () => screen.getByLabelText(new RegExp(`^${copy.message}`)) as HTMLTextAreaElement;
  const subject = () => screen.getByLabelText(new RegExp(`^${copy.subject}`)) as HTMLInputElement;
  async function prepareRequest() {
    await user.selectOptions(screen.getByLabelText(c.language), 'en');
    await user.selectOptions(screen.getByLabelText(new RegExp(`^${copy.sender}`)), 'smtp:ready');
    await user.click(create());
  }

  it('asks for a draft of the exact revision on screen, for the chosen recipient, with no sender picked for the user', async () => {
    await user.selectOptions(screen.getByLabelText(c.language), 'en');
    expect((screen.getByLabelText(new RegExp(`^${copy.sender}`)) as HTMLSelectElement).value).toBe('');
    expect(create().disabled).toBe(true); // no sender was chosen for the user, so nothing can be requested yet

    await prepareRequest();

    expect(await screen.findByRole('button', { name: c.apply })).toBeTruthy();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ ...source, recipient: 'buyer@example.com', senderIdentityId: 'smtp:ready' });
    expect(message().value).toBe('Hello'); // nothing is applied until the user asks
    expect(subject().value).toBe('Quotation Q-15');
  });

  it('applying the AI draft replaces the subject and the text of the quotation email', async () => {
    await prepareRequest();
    await user.click(await screen.findByRole('button', { name: c.apply }));

    expect(message().value).toBe('Drafted body');
    expect(subject().value).toBe('Drafted subject');
  });
});
