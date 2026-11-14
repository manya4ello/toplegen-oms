import type { QuotationDeliveryContext } from '@/lib/domain';
import {
  clearResolvedQuotationOperations,
  currentQuotationDeliveryLookup,
  defaultQuotationDeliveryDraft,
  prepareQuotationDeliveryOperation,
  prepareQuotationResolutionOperation,
  quotationDeliveryDraftValid,
  reconcileQuotationDeliverySender,
  runDurableOperation,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
  shouldClearQuotationSendOperation,
} from './quotation-delivery-model';

const context: QuotationDeliveryContext = {
  quotation: {
    id: '10000000-0000-4000-8000-000000000001',
    quotationNo: 'Q-15',
    status: 'approved',
    deliveryState: 'not_sent',
    currentRevision: {
      revisionId: 'revision-2', revisionNo: 2, snapshotHash: 'hash-2',
      approvalRequired: true, approvalValid: true,
    },
    customerCompanyId: '20000000-0000-4000-8000-000000000001',
    customerCompanyName: 'Customer',
  },
  recipients: [
    { id: 'contact:30000000-0000-4000-8000-000000000001', sourceType: 'contact', sourceId: '30000000-0000-4000-8000-000000000001', email: 'other@example.com', displayName: 'Other', isRecommended: false },
    { id: 'contact:30000000-0000-4000-8000-000000000002', sourceType: 'contact', sourceId: '30000000-0000-4000-8000-000000000002', email: 'buyer@example.com', displayName: 'Buyer', isRecommended: true },
  ],
  senderIdentities: [
    { id: 'gmail:not-ready', provider: 'gmail', fromEmail: 'old@example.com', displayName: null, ready: false, reason: 'Reconnect' },
    { id: 'smtp:ready', provider: 'smtp', fromEmail: 'sales@example.com', displayName: 'Sales', ready: true, reason: null },
  ],
  generatedDocuments: [
    { id: '40000000-0000-4000-8000-000000000001', title: 'RU PDF', language: 'ru', sourceRevisionId: 'revision-2', sourceRevisionNo: 2, artifactSha256: 'hash', artifactSize: 100, sendStatus: 'created' },
  ],
  deliveries: [],
  draft: { language: 'ru', subject: 'КП Q-15', bodyText: 'Здравствуйте' },
  actions: { canSend: true, canLookupProvider: false, canResolveUnknown: false },
  blockers: [],
};

describe('quotation durable delivery model', () => {
  it('defaults the sender to an explicit empty selection', () => {
    expect(defaultQuotationDeliveryDraft(context)).toEqual({
      recipientCandidateId: 'contact:30000000-0000-4000-8000-000000000002',
      senderIdentityId: '',
      generatedDocumentId: '40000000-0000-4000-8000-000000000001',
      language: 'ru',
      subject: 'КП Q-15',
      bodyText: 'Здравствуйте',
    });
  });

  it('requires an explicit ready sender before the draft is valid', () => {
    const draft = defaultQuotationDeliveryDraft(context);

    expect(quotationDeliveryDraftValid(context, draft)).toBe(false);
    expect(
      quotationDeliveryDraftValid(context, {
        ...draft,
        senderIdentityId: 'smtp:ready',
      }),
    ).toBe(true);
    expect(
      quotationDeliveryDraftValid(context, {
        ...draft,
        senderIdentityId: 'gmail:not-ready',
      }),
    ).toBe(false);
  });

  it('keeps an explicit ready sender and clears one that is removed or revoked', () => {
    const selected = {
      ...defaultQuotationDeliveryDraft(context),
      senderIdentityId: 'smtp:ready',
    };

    expect(reconcileQuotationDeliverySender(context, selected)).toBe(selected);
    expect(
      reconcileQuotationDeliverySender(context, {
        ...selected,
        senderIdentityId: 'gmail:not-ready',
      }).senderIdentityId,
    ).toBe('');
    expect(
      reconcileQuotationDeliverySender(context, {
        ...selected,
        senderIdentityId: 'removed',
      }).senderIdentityId,
    ).toBe('');
  });

  it('reuses a key for the same immutable send intent and rotates it after any field changes', () => {
    const draft = defaultQuotationDeliveryDraft(context);
    const first = prepareQuotationDeliveryOperation(null, context, draft, () => 'send-key-1');
    const replay = prepareQuotationDeliveryOperation(first, context, draft, () => 'unused');
    const changed = prepareQuotationDeliveryOperation(first, context, { ...draft, subject: 'Changed' }, () => 'send-key-2');

    expect(replay).toBe(first);
    expect(changed.key).toBe('send-key-2');
    expect(changed.fingerprint).not.toBe(first.fingerprint);
  });

  it('keeps resolution idempotency separate and includes evidence in the intent', () => {
    const first = prepareQuotationResolutionOperation(null, '50000000-0000-4000-8000-000000000001', 'confirmed_delivered', 'Provider trace', () => 'resolve-key-1');
    const replay = prepareQuotationResolutionOperation(first, '50000000-0000-4000-8000-000000000001', 'confirmed_delivered', 'Provider trace', () => 'unused');
    const changed = prepareQuotationResolutionOperation(first, '50000000-0000-4000-8000-000000000001', 'confirmed_not_delivered', 'Mailbox check', () => 'resolve-key-2');

    expect(replay).toBe(first);
    expect(changed.key).toBe('resolve-key-2');
  });

  it('starts a new intentional attempt after proven pre-provider failure but preserves ambiguous lineage', () => {
    expect(shouldClearQuotationSendOperation('failed_before_send')).toBe(true);
    expect(shouldClearQuotationSendOperation('sent')).toBe(true);
    expect(shouldClearQuotationSendOperation('outcome_unknown')).toBe(false);
    expect(shouldClearQuotationSendOperation('sending')).toBe(false);
  });

  it('cancels provider work and resets pending state when durable storage throws', async () => {
    const storage = {
      getItem: () => { throw new DOMException('blocked', 'SecurityError'); },
      setItem: () => { throw new DOMException('blocked', 'SecurityError'); },
      removeItem: () => { throw new DOMException('blocked', 'SecurityError'); },
    } as unknown as Storage;
    const draft = defaultQuotationDeliveryDraft(context);
    const first = prepareQuotationDeliveryOperation(null, context, draft, () => 'memory-key');

    expect(safeStorageGet(storage, 'intent')).toBeNull();
    expect(safeStorageSet(storage, 'intent', JSON.stringify(first))).toBe(false);
    expect(() => safeStorageRemove(storage, 'intent')).not.toThrow();
    const request = jest.fn().mockResolvedValue('sent');
    const pending: boolean[] = [];
    const result = await runDurableOperation({
      storage,
      storageKey: 'intent',
      operation: first,
      request,
      setPending: (value) => pending.push(value),
    });
    expect(result).toEqual({ started: false, reason: 'storage_unavailable' });
    expect(request).not.toHaveBeenCalled();
    expect(pending).toEqual([true, false]);
    expect(prepareQuotationDeliveryOperation(first, context, draft, () => 'unused')).toBe(first);
  });

  it('starts a new send lineage after an unknown outcome is manually confirmed not delivered', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    } as unknown as Storage;
    const draft = defaultQuotationDeliveryDraft(context);
    const retainedUnknown = prepareQuotationDeliveryOperation(null, context, draft, () => 'unknown-send-key');
    values.set('send', JSON.stringify(retainedUnknown));
    values.set('resolve', JSON.stringify({ key: 'resolve-key', fingerprint: 'resolution' }));

    const cleared = clearResolvedQuotationOperations(storage, 'send', 'resolve');
    const next = prepareQuotationDeliveryOperation(cleared.sendOperation, context, draft, () => 'new-send-key');

    expect(cleared).toEqual({ sendOperation: null, resolveOperation: null });
    expect(values.size).toBe(0);
    expect(next.key).toBe('new-send-key');
    expect(next.key).not.toBe(retainedUnknown.key);
  });

  it('ignores provider lookup evidence from a previous unknown delivery', () => {
    const oldLookup = {
      deliveryId: '50000000-0000-4000-8000-000000000001',
      status: 'confirmed_delivered' as const,
      providerMessageId: 'provider-1',
      checkedAt: '2026-07-14T08:00:00.000Z',
    };
    expect(currentQuotationDeliveryLookup(oldLookup, oldLookup.deliveryId)).toBe(oldLookup);
    expect(currentQuotationDeliveryLookup(oldLookup, '50000000-0000-4000-8000-000000000002')).toBeNull();
  });
});
