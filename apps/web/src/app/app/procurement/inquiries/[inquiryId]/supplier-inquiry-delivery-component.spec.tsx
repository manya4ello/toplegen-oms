/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SupplierInquiryDeliveryAttempt, SupplierInquiryDeliveryContext } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { deliveryBlockerLabel, SupplierInquiryDeliveryWorkspace } from './supplier-inquiry-delivery-workspace';

const user = userEvent.setup({ delay: null });
const copy = dict.en.pages.procurementInquiryDelivery;
const scope = { tenantId: 'tenant-1', userId: 'user-1' };

const attempt = (status: SupplierInquiryDeliveryAttempt['status']): SupplierInquiryDeliveryAttempt => ({
  id: 'delivery-1', revision: 1, status, provider: 'smtp', senderFromEmail: 'procurement@example.test',
  recipientEmail: 'supplier@example.test', subjectSnapshot: 'Supplier inquiry INQ-001', providerMessageId: null,
  rfcMessageId: '<inquiry-1@example.test>', failureCode: null, failureDetail: null,
  createdAt: '2026-07-12T10:00:00.000Z', updatedAt: '2026-07-12T10:01:00.000Z',
});

function contextIn(state: SupplierInquiryDeliveryContext['inquiry']['deliveryState'] = 'not_sent', deliveries: SupplierInquiryDeliveryAttempt[] = []): SupplierInquiryDeliveryContext {
  return {
    inquiry: {
      id: 'inquiry-1', inquiryNo: 'INQ-001', status: 'draft', deliveryState: state, supplierCompanyId: 'supplier-1',
      supplierCompanyName: 'Supplier One', sourceRfqId: 'rfq-1', sourceRfqNo: 'RFQ-001', deadlineAt: null,
      updatedAt: '2026-07-12T10:00:00.000Z',
      lines: [{ id: 'line-1', lineNo: 1, requestedText: 'Bearing 6204', quantity: 12, uom: 'pcs',
        requestedDueDate: '2026-08-01T00:00:00.000Z', supplierProductCode: 'BR-6204' }],
    },
    recipients: [{ id: 'recipient-1', sourceType: 'contact', sourceId: 'contact-1', email: 'supplier@example.test',
      displayName: 'Supplier buyer', isRecommended: true }],
    senderIdentities: [{ id: 'smtp:1', kind: 'smtp', fromEmail: 'procurement@example.test', displayName: 'Procurement', ready: true, reason: null }],
    languages: ['en', 'ru', 'he'], defaultLanguage: 'en',
    preview: { language: 'en', templateVersion: 'supplier-inquiry-v1', subject: 'Supplier inquiry INQ-001',
      bodyText: 'Please quote the requested items.', bodyHtml: '<p>Please quote the requested items.</p>' },
    deliveries, actions: { canSend: true, canResolveUnknown: state === 'outcome_unknown' }, blockers: [],
  };
}

function show(context: SupplierInquiryDeliveryContext, props: { canSend?: boolean; locale?: 'en' | 'ru' | 'he' } = {}) {
  const locale = props.locale ?? 'en';
  render(<SupplierInquiryDeliveryWorkspace initialContext={context} locale={locale} copy={dict[locale].pages.procurementInquiryDelivery}
    canSend={props.canSend ?? true} storageScope={scope} />);
}
const sendButton = (name: string = copy.send) => screen.getByRole('button', { name }) as HTMLButtonElement;
const chooseSender = () => user.selectOptions(screen.getByRole('combobox', { name: copy.sender }), 'smtp:1');

describe('supplier inquiry delivery workspace', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; window.localStorage.clear(); });

  it('sends only once a ready sender is chosen, and says so when the server then reports it sent', async () => {
    const posts: Array<{ url: string; key: string; body: Record<string, unknown> }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, key: (init.headers as Record<string, string>)['Idempotency-Key']!, body: JSON.parse(String(init.body)) });
        return jsonResponse({}, 201);
      }
      return jsonResponse(contextIn('sent', [attempt('sent')]));
    }) as never;
    show(contextIn());
    expect(sendButton().disabled).toBe(true);

    await chooseSender();
    await user.click(sendButton());

    expect(await screen.findByText(copy.sentNotice)).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('/api/proxy/procurement/inquiries/inquiry-1/deliveries');
    expect(posts[0]!.key).toBeTruthy();
    expect(posts[0]!.body).toMatchObject({ recipientCandidateId: 'recipient-1', senderIdentityId: 'smtp:1', language: 'en' });
    expect((document.querySelector('[aria-describedby="delivery-submit-help"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a read-only explanation and keeps send disabled even with complete routing', async () => {
    show(contextIn(), { canSend: false });
    await chooseSender();

    expect(screen.getAllByText(copy.readOnlyHint).length).toBeGreaterThan(0);
    expect(sendButton().disabled).toBe(true);
    expect(sendButton().getAttribute('aria-describedby')).toBe('delivery-submit-help');
  });

  describe('after an unknown delivery outcome', () => {
    const unknown = () => contextIn('outcome_unknown', [attempt('outcome_unknown')]);

    it('offers an evidence-based resolution instead of a resend', async () => {
      show(unknown());
      await chooseSender();

      expect(screen.getByRole('heading', { name: copy.unknownHeading })).toBeTruthy();
      expect(screen.getAllByText(copy.resolveBeforeSend).length).toBeGreaterThan(0);
      expect(sendButton().disabled).toBe(true);
      expect(screen.getByRole('button', { name: copy.saveResolution }).hasAttribute('disabled')).toBe(true);
    });

    it('needs a written evidence note, and for "not delivered" also an acknowledged duplicate risk', async () => {
      show(unknown());
      const save = () => screen.getByRole('button', { name: copy.saveResolution }) as HTMLButtonElement;

      await user.type(screen.getByLabelText(copy.evidenceNote), 'Supplier confirms receipt');
      expect(save().disabled).toBe(false);

      await user.click(screen.getByRole('radio', { name: copy.confirmedNotDelivered }));
      expect(save().disabled).toBe(true);
      await user.click(screen.getByRole('checkbox', { name: copy.duplicateRiskAcknowledgement }));
      expect(save().disabled).toBe(false);
    });

    it('posts the decision and note for the unresolved attempt and tells the operator it was saved', async () => {
      const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
      global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') { posts.push({ url, body: JSON.parse(String(init.body)) }); return jsonResponse({}, 200); }
        return jsonResponse(contextIn('confirmed_delivered', [attempt('confirmed_delivered')]));
      }) as never;
      show(unknown());

      await user.type(screen.getByLabelText(copy.evidenceNote), 'Supplier confirms receipt');
      await user.click(screen.getByRole('button', { name: copy.saveResolution }));

      expect(await screen.findByText(copy.resolvedNotice)).toBeTruthy();
      expect(posts).toEqual([{
        url: '/api/proxy/procurement/inquiry-deliveries/delivery-1/resolve',
        body: { decision: 'confirmed_delivered', evidenceNote: 'Supplier confirms receipt' },
      }]);
    });
  });

  it('blocks send after a clean failure until the retry is prepared', async () => {
    show(contextIn('failed_before_send', [attempt('failed_before_send')]));
    await chooseSender();

    expect(screen.getAllByText(copy.prepareRetryHint).length).toBeGreaterThan(0);
    expect(sendButton(copy.retrySend).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: copy.prepareRetry }));

    expect(sendButton(copy.retrySend).disabled).toBe(false);
  });

  it('shows a blocker in the operator language and never the raw server text', () => {
    const context = contextIn();
    context.blockers = [{ code: 'RECIPIENT_NOT_AVAILABLE', message: 'Supplier has no active email contact or channel' }];
    show(context, { locale: 'ru' });

    expect(screen.getByText(dict.ru.pages.procurementInquiryDelivery.blockers.RECIPIENT_NOT_AVAILABLE)).toBeTruthy();
    expect(screen.queryByText('Supplier has no active email contact or channel')).toBeNull();
  });

  it('falls back to the server message for a blocker code it does not know', () => {
    expect(deliveryBlockerLabel(copy, { code: 'FUTURE_BLOCKER', message: 'Safe server fallback' })).toBe('Safe server fallback');
  });

  it('keeps Hebrew lines as a list, not a table, and isolates the left-to-right addresses', () => {
    const context = contextIn('not_sent', [attempt('sent')]);
    show(context, { locale: 'he' });
    const he = dict.he.pages.procurementInquiryDelivery;

    const lines = screen.getByRole('region', { name: he.linesHeading });
    expect(within(lines).getByRole('list')).toBeTruthy();
    expect(document.querySelector('table')).toBeNull();
    // No browser test covers this page: the single column on phones that widens on large screens is guarded here.
    expect(document.querySelector('[class*="grid gap-4 lg:grid-cols-"]')).not.toBeNull();
    expect(screen.getByRole('combobox', { name: he.recipient }).getAttribute('dir')).toBe('ltr');
    expect(screen.getAllByText('supplier@example.test').some((node) => node.getAttribute('dir') === 'ltr')).toBe(true);
  });
});
