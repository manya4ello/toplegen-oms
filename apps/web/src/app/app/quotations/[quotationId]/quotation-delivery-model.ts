import type {
  QuotationDeliveryContext,
  QuotationDeliveryLanguage,
  QuotationDeliveryLookupResult,
  QuotationDeliveryRequest,
  QuotationDeliveryStatus,
} from '@/lib/domain';

export interface QuotationDeliveryDraft {
  recipientCandidateId: string;
  senderIdentityId: string;
  generatedDocumentId: string;
  language: QuotationDeliveryLanguage;
  subject: string;
  bodyText: string;
}

export interface QuotationDeliveryOperation {
  key: string;
  fingerprint: string;
}

export function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function safeStorageGet(storage: Storage | null, key: string) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function safeStorageSet(
  storage: Storage | null,
  key: string,
  value: string,
) {
  try {
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeStorageRemove(storage: Storage | null, key: string) {
  try {
    storage?.removeItem(key);
  } catch {
    // A blocked cleanup must never hide the already durable server outcome.
  }
}

export async function runDurableOperation<T>({
  storage,
  storageKey,
  operation,
  request,
  setPending,
}: {
  storage: Storage | null;
  storageKey: string;
  operation: QuotationDeliveryOperation;
  request: () => Promise<T>;
  setPending: (pending: boolean) => void;
}): Promise<
  | { started: false; reason: 'storage_unavailable' }
  | { started: true; value: T }
> {
  setPending(true);
  if (!safeStorageSet(storage, storageKey, JSON.stringify(operation))) {
    setPending(false);
    return { started: false, reason: 'storage_unavailable' };
  }
  try {
    return { started: true, value: await request() };
  } finally {
    setPending(false);
  }
}

export function shouldClearQuotationSendOperation(
  status: QuotationDeliveryStatus,
) {
  return (
    status === 'sent' ||
    status === 'confirmed_delivered' ||
    status === 'failed_before_send'
  );
}

export function currentQuotationDeliveryLookup(
  lookup: QuotationDeliveryLookupResult | null,
  deliveryId: string | null,
) {
  return lookup && deliveryId && lookup.deliveryId === deliveryId ? lookup : null;
}

export function clearResolvedQuotationOperations(
  storage: Storage | null,
  sendStorageKey: string,
  resolveStorageKey: string,
) {
  safeStorageRemove(storage, sendStorageKey);
  safeStorageRemove(storage, resolveStorageKey);
  return {
    sendOperation: null,
    resolveOperation: null,
  } satisfies {
    sendOperation: QuotationDeliveryOperation | null;
    resolveOperation: QuotationDeliveryOperation | null;
  };
}

export function defaultQuotationDeliveryDraft(
  context: QuotationDeliveryContext,
): QuotationDeliveryDraft {
  const recipient =
    context.recipients.find((item) => item.isRecommended) ?? context.recipients[0];
  const document =
    context.generatedDocuments.find(
      (item) => item.language === context.draft.language,
    ) ?? context.generatedDocuments[0];
  return {
    recipientCandidateId: recipient?.id ?? '',
    senderIdentityId: '',
    generatedDocumentId: document?.id ?? '',
    language: document?.language ?? context.draft.language,
    subject: context.draft.subject,
    bodyText: context.draft.bodyText,
  };
}

export function reconcileQuotationDeliverySender(
  context: QuotationDeliveryContext,
  draft: QuotationDeliveryDraft,
): QuotationDeliveryDraft {
  const senderIsReady = context.senderIdentities.some(
    (item) => item.id === draft.senderIdentityId && item.ready,
  );
  return senderIsReady ? draft : { ...draft, senderIdentityId: '' };
}

export function buildQuotationDeliveryRequest(
  context: QuotationDeliveryContext,
  draft: QuotationDeliveryDraft,
): QuotationDeliveryRequest {
  return {
    revisionId: context.quotation.currentRevision.revisionId,
    revisionNo: context.quotation.currentRevision.revisionNo,
    generatedDocumentId: draft.generatedDocumentId,
    recipientCandidateId: draft.recipientCandidateId,
    senderIdentityId: draft.senderIdentityId,
    language: draft.language,
    subject: draft.subject.trim(),
    bodyText: draft.bodyText.trim(),
  };
}

function operation(
  stored: QuotationDeliveryOperation | null,
  fingerprint: string,
  createKey: () => string,
): QuotationDeliveryOperation {
  if (stored?.fingerprint === fingerprint && stored.key.trim()) return stored;
  return { key: createKey(), fingerprint };
}

export function prepareQuotationDeliveryOperation(
  stored: QuotationDeliveryOperation | null,
  context: QuotationDeliveryContext,
  draft: QuotationDeliveryDraft,
  createKey: () => string = () => crypto.randomUUID(),
) {
  const request = buildQuotationDeliveryRequest(context, draft);
  return operation(
    stored,
    JSON.stringify(['send', context.quotation.id, request]),
    createKey,
  );
}

export function prepareQuotationResolutionOperation(
  stored: QuotationDeliveryOperation | null,
  deliveryId: string,
  decision: 'confirmed_delivered' | 'confirmed_not_delivered',
  evidenceNote: string,
  createKey: () => string = () => crypto.randomUUID(),
) {
  return operation(
    stored,
    JSON.stringify(['resolve', deliveryId, decision, evidenceNote.trim()]),
    createKey,
  );
}

export function parseQuotationDeliveryOperation(value: string | null) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<QuotationDeliveryOperation>;
    return typeof parsed.key === 'string' && parsed.key.length > 0 &&
      typeof parsed.fingerprint === 'string' && parsed.fingerprint.length > 0
      ? { key: parsed.key, fingerprint: parsed.fingerprint }
      : null;
  } catch {
    return null;
  }
}

export function quotationDeliveryDraftValid(
  context: QuotationDeliveryContext,
  draft: QuotationDeliveryDraft,
) {
  return Boolean(
    context.recipients.some((item) => item.id === draft.recipientCandidateId) &&
      context.senderIdentities.some(
        (item) => item.id === draft.senderIdentityId && item.ready,
      ) &&
      context.generatedDocuments.some(
        (item) =>
          item.id === draft.generatedDocumentId && item.language === draft.language,
      ) &&
      draft.subject.trim() &&
      !/[\r\n]/.test(draft.subject) &&
      draft.bodyText.trim(),
  );
}
