import { buildIntakeInput, canApplyIntake, draftFromPreview, emptyIntakeDraft, emptyIntakeLine, intakeStorageKey, isExternalHistory, matchOriginals, normalizePreview, readRecovery, saveRecovery, releaseRejectedReview, isDefinitiveReviewRefusal, type IntakeActor, type IntakePreview, type IntakeRecovery, type OriginalFile } from './external-intake';

const original: OriginalFile = { fileId: 'original', fileName: 'source.txt', mimeType: 'text/plain', fileSize: 10, contentHash: 'a'.repeat(64) };
const actor: IntakeActor = { id: 'actor', tenantId: 'tenant', permissions: ['sales_order.read', 'sales_order.manage'] };
const preview: IntakePreview = { id: 'review', previewHash: 'hash', expiresAt: '2099-01-01T00:00:00Z', status: 'previewed', files: [original], input: { sourceReference: 'PO-17', lines: [{ lineId: 'unknown-line', requestedText: 'Named unknown insert', productId: null }] }, canonicalEntities: [], reconciliation: { unmatchedLineIds: ['unknown-line'], blockingReasons: [], details: {} }, receipt: null };

it.each(['not_executed', 'executed'] as const)('retains the customer PO promise projection for %s without changing source input', executionAssessment => {
  const input = Object.freeze({ ...preview.input, executionAssessment });
  const response = { input, previewId: preview.id, previewHash: preview.previewHash, expiresAt: preview.expiresAt, ledgerStatus: 'previewed', deliveryPromiseRequiresConfirmation: true };
  const normalized = normalizePreview('customer_po', response);
  expect(normalized.deliveryPromiseRequiresConfirmation).toBe(true);
  expect(normalized.input).toBe(input);
  expect(normalized.input).not.toHaveProperty('promisedDate');
  expect(normalized.previewHash).toBe(preview.previewHash);
  expect(normalizePreview('customer_po', { ...response, deliveryPromiseRequiresConfirmation: false }).deliveryPromiseRequiresConfirmation).toBe(false);
  expect(normalizePreview('supplier_po', response)).not.toHaveProperty('deliveryPromiseRequiresConfirmation');
});

describe('external intake source and recovery boundaries', () => {
  it('keeps the customer PO issue and explicitly entered promised dates distinct', () => {
    const draft = { ...emptyIntakeDraft(), partyId: 'customer', sourceReference: 'Synthetic PO', executionAssessment: 'not_executed',
      facts: { customerTaxId: '000-9', sourceIssuedAt: '2026-12-01', currencyCode: 'USD', paymentTerms: 'Net 30', incoterm: 'EXW' },
      lines: [{ ...emptyIntakeLine('line'), requestedText: 'Synthetic part', quantity: '2', uom: 'pcs', unitPrice: '10' }] };
    expect(buildIntakeInput('customer_po', draft, [original])).not.toHaveProperty('promisedDate');
    expect(buildIntakeInput('customer_po', { ...draft, facts: { ...draft.facts, promisedDate: '2026-12-08' } }, [original]))
      .toMatchObject({ sourceIssuedAt: '2026-12-01', promisedDate: '2026-12-08' });
  });
  it('restores an unmatched documentary buyer and preserves the absence or exact spelling of its tax ID', () => {
    const draft={...emptyIntakeDraft(),sourceReference:'PO-262',executionAssessment:'not_executed',facts:{customerParty:'Buyer in original',sourceIssuedAt:'2026-01-12',currencyCode:'EUR',paymentTerms:'30 days',incoterm:'DAP'},lines:[{...emptyIntakeLine('line'),uom:'pcs',quantity:'4',unitPrice:'12.50',requestedText:'Synthetic insert'}]};
    const source=buildIntakeInput('customer_po',draft,[original]);
    expect(source).toMatchObject({customerCompanyId:null,sourceFacts:{customerParty:'Buyer in original'},lines:[{quantity:4,unitPrice:12.5}],files:[original]});
    expect(source).not.toHaveProperty('customerTaxId');
    expect(draftFromPreview(source).partyId).toBe('');
    const withTax=buildIntakeInput('customer_po',{...draft,facts:{...draft.facts,customerTaxId:'000-12X'}},[original]);
    expect(draftFromPreview(withTax).facts.customerTaxId).toBe('000-12X');
  });
  it('keeps supplier history unknown facts absent and exact decimals as strings', () => {
    const draft = { ...emptyIntakeDraft(), partyId: 'supplier', sourceReference: 'Invoice 17', executionAssessment: 'historical', lines: [{ ...emptyIntakeLine('line'), requestedText: 'Named source row', quantity: '100000000000.000001', unitPrice: '0,010000' }] };
    expect(buildIntakeInput('supplier_po', draft, [original])).toEqual({
      supplierCompanyId: 'supplier', sourceReference: 'Invoice 17', executionAssessment: 'historical', files: [original],
      lines: [{ lineId: 'line', productId: null, requestedText: 'Named source row', quantity: '100000000000.000001', unitPrice: '0.010000', uom: null }],
    });
  });
  it('requires real incoming parent/line selection and retains distinct document numbers', () => {
    const draft = { ...emptyIntakeDraft(), partyId: 'supplier', sourceReference: 'IN-17', executionAssessment: 'historical', facts: { documentNumbers: 'Invoice A\nInvoice B' }, lines: [{ ...emptyIntakeLine('line'), requestedText: 'Unknown source item' }] };
    expect(() => buildIntakeInput('inbound_shipment', draft, [original])).toThrow('selectParent');
    draft.lines[0]!.purchaseOrderId = 'parent'; draft.lines[0]!.sourceLineId = 'literal-line';
    expect(buildIntakeInput('inbound_shipment', draft, [original])).toMatchObject({ documentNumbers: ['Invoice A', 'Invoice B'], lines: [{ purchaseOrderId: 'parent', sourceLineId: 'literal-line', quantity: null, unitPrice: null, productId: null, uom: null }] });
  });
  it('adapts the actual customer preview and preserves named unmatched IDs', () => {
    const response = normalizePreview('customer_po', { previewId: 'review', previewHash: 'hash', ledgerStatus: 'applying', status: 'ready', input: preview.input, expiresAt: preview.expiresAt, unmatchedLines: [{ lineId: 'unknown-line', requestedText: 'Named unknown insert' }], reconciliation: { canonical: null }, files: [original], canonicalEntities: [], receipt: null });
    expect(response.status).toBe('applying');
    expect(response.reconciliation.unmatchedLineIds).toEqual(['unknown-line']);
    expect(response.input).toEqual(preview.input);
  });
  it.each(['supplier_po', 'inbound_shipment'] as const)('adapts %s previewId and ledgerStatus without inventing a ledger response shape', kind => {
    const result = normalizePreview(kind, { previewId: 'review', previewHash: 'hash', ledgerStatus: 'applying', expiresAt: preview.expiresAt, input: preview.input, files: [original], canonicalEntities: [], reconciliation: preview.reconciliation, receipt: null });
    expect(result).toEqual({ ...preview, status: 'applying' });
  });
  it('refuses missing acknowledgement, expired review, blocked reconciliation and wrong native permission', () => {
    expect(canApplyIntake(actor, 'customer_po', preview, [])).toBe(false);
    expect(canApplyIntake(actor, 'customer_po', preview, ['unknown-line'])).toBe(true);
    expect(canApplyIntake({ ...actor, permissions: ['sales_order.read', 'purchase_order.write'] }, 'customer_po', preview, ['unknown-line'])).toBe(false);
    expect(canApplyIntake(actor, 'customer_po', { ...preview, expiresAt: '2000-01-01' }, ['unknown-line'])).toBe(false);
    expect(canApplyIntake(actor, 'customer_po', { ...preview, reconciliation: { ...preview.reconciliation, blockingReasons: ['source_reference_conflict'] } }, ['unknown-line'])).toBe(false);
    expect(canApplyIntake(actor, 'customer_po', null, ['unknown-line'])).toBe(false);
  });
  it('permits post-checkpoint recovery after review TTL but never applies an already applied lookup', () => {
    expect(canApplyIntake(actor, 'customer_po', { ...preview, expiresAt: '2000-01-01', status: 'applying' }, ['unknown-line'])).toBe(true);
    expect(canApplyIntake(actor, 'customer_po', { ...preview, status: 'applied' }, ['unknown-line'])).toBe(false);
  });
  it('restores the same operation key without storing source facts or file bytes', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    const key = intakeStorageKey(actor, 'customer_po');
    const pending: IntakeRecovery = { previewId: preview.id, operationKey: 'same-attempt', applyStarted: true, files: [original] };
    saveRecovery(storage, key, pending);
    expect(readRecovery(storage, key)).toEqual(pending);
    expect(() => saveRecovery(storage, key, { ...pending, operationKey: 'other-operation', applyStarted: false })).toThrow('pending');
    expect(readRecovery(storage, key)).toEqual(pending);
    expect(Object.keys(JSON.parse(data.get(key)!)).sort()).toEqual(['applyStarted', 'files', 'operationKey', 'previewId']);
    expect(readRecovery(storage, intakeStorageKey({ ...actor, id: 'other' }, 'customer_po'))).toBeNull();
    expect(readRecovery(storage, intakeStorageKey({ ...actor, tenantId: 'other' }, 'customer_po'))).toBeNull();
    expect(() => saveRecovery({ ...storage, setItem: () => { throw new Error('blocked'); } }, key, pending)).toThrow('blocked');
    expect(readRecovery(storage, key)).toEqual(pending);
  });
  it('accepts exact reselected originals in changed order and refuses changed bytes or metadata', () => {
    const second = { ...original, fileId: 'invoice-b', fileName: 'invoice-b.txt' };
    expect(matchOriginals([original, second], [second, original])).toEqual([1, 0]);
    expect(matchOriginals([original], [{ ...original, contentHash: 'b'.repeat(64) }])).toBeNull();
    expect(matchOriginals([original], [{ ...original, fileName: 'renamed.txt' }])).toBeNull();
    expect(matchOriginals([original], [{ ...original, mimeType: '' }])).toBeNull();
    expect(matchOriginals([original, second], [original])).toBeNull();
  });
  it('restores source assertions from the authorized preview without inferring missing facts', () => {
    const draft = draftFromPreview({ supplierCompanyId: 'supplier', sourceReference: 'S-1', executionAssessment: 'historical', assertions: { paymentAssessment: 'paid' }, lines: [{ lineId: 'one', requestedText: 'Literal source', productId: null, quantity: null, uom: null, unitPrice: null }] });
    expect(draft.facts.paymentAssessment).toBe('paid');
    expect(draft.facts.sourceIssuedAt).toBeUndefined();
    expect(draft.lines[0]).toMatchObject({ productId: '', quantity: '', unitPrice: '', uom: '' });
  });
  it('separates archival records from ordinary sourced and active external records', () => {
    expect(isExternalHistory({ origin: 'external_history', status: 'historical_executed' })).toBe(true);
    expect(isExternalHistory({ origin: 'sourced', status: 'confirmed' })).toBe(false);
    expect(isExternalHistory({ origin: 'external_document', status: 'sent' })).toBe(false);
  });
});


describe('definitive pre-checkpoint refusal recovery', () => {
  const pending: IntakeRecovery = { previewId: preview.id, operationKey: 'unchanged-operation', applyStarted: true, files: [original], rejection: { status: 409, code: 'SUPPLIER_PO_PREVIEW_STALE' } };
  it('classifies only supported definitive apply refusals, never access or delivery failures', () => {
    expect(isDefinitiveReviewRefusal(409, 'SUPPLIER_PO_PREVIEW_STALE')).toBe(true);
    expect(isDefinitiveReviewRefusal(409, 'INBOUND_PREVIEW_STALE')).toBe(true);
    expect(isDefinitiveReviewRefusal(409, 'CUSTOMER_PO_IMPORT_PREVIEW_STALE')).toBe(true);
    for (const status of [0, 401, 403, 500, 503]) expect(isDefinitiveReviewRefusal(status, 'SUPPLIER_PO_PREVIEW_STALE')).toBe(false);
    expect(isDefinitiveReviewRefusal(409, 'INTAKE_OPERATION_IN_PROGRESS')).toBe(false);
  });
  it('retains the pointer on uncertain, applying, applied, expired or checkpointed lookup', () => {
    let raw = JSON.stringify(pending);
    const storage = { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; } };
    for (const status of ['applying', 'applied', 'expired'] as const) expect(releaseRejectedReview(storage, 'key', pending, { ...preview, status })).toEqual(pending);
    expect(releaseRejectedReview(storage, 'key', pending, { ...preview, canonicalEntities: [{ slot: 'one', entityType: 'purchase_order', entityId: 'po' }] })).toEqual(pending);
    expect(releaseRejectedReview(storage, 'key', pending, { ...preview, id: 'other' })).toEqual(pending);
    expect(releaseRejectedReview(storage, 'key', { ...pending, rejection: undefined }, preview).applyStarted).toBe(true);
    expect(raw).toBe(JSON.stringify(pending));
  });
  it('persists the released review before enabling edits and refuses storage failure or another operation', () => {
    let raw = JSON.stringify(pending);
    const storage = { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; } };
    expect(() => releaseRejectedReview({ ...storage, setItem: () => { throw new Error('blocked'); } }, 'key', pending, preview)).toThrow('blocked');
    expect(raw).toBe(JSON.stringify(pending));
    const released = releaseRejectedReview(storage, 'key', pending, preview);
    expect(released).toEqual({ ...pending, applyStarted: false });
    expect(readRecovery(storage, 'key')).toEqual(released);
    raw = JSON.stringify({ ...pending, operationKey: 'another-operation' });
    expect(() => releaseRejectedReview(storage, 'key', pending, preview)).toThrow('pending');
    expect(JSON.parse(raw).operationKey).toBe('another-operation');
  });
});


describe('authoritative terminal expiry recovery', () => {
  const saved: IntakeRecovery = { previewId: preview.id, operationKey: 'expired-operation', applyStarted: true, files: [original] };
  const expired: IntakePreview = { ...preview, status: 'expired', expiresAt: '2000-01-01T00:00:00Z' };
  it('releases a past-expired empty lookup without a prior error and persists before reload', () => {
    let raw = JSON.stringify(saved);
    const storage = { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; } };
    const released = releaseRejectedReview(storage, 'key', saved, expired);
    expect(released).toEqual({ ...saved, applyStarted: false });
    expect(readRecovery(storage, 'key')).toEqual(released);
  });
  it('retains uncertainty for malformed/future expiry, wrong identity, effects or nonterminal lookup', () => {
    const raw = JSON.stringify(saved);
    const storage = { getItem: () => raw, setItem: () => { throw new Error('must not write'); } };
    for (const expiresAt of ['not-a-date', '2099-01-01T00:00:00Z']) expect(releaseRejectedReview(storage, 'key', saved, { ...expired, expiresAt })).toEqual(saved);
    for (const status of ['previewed', 'applying', 'applied'] as const) expect(releaseRejectedReview(storage, 'key', saved, { ...expired, status })).toEqual(saved);
    expect(releaseRejectedReview(storage, 'key', saved, { ...expired, id: 'another-preview' })).toEqual(saved);
    expect(releaseRejectedReview(storage, 'key', saved, { ...expired, canonicalEntities: [{ slot: 'one', entityType: 'purchase_order', entityId: 'po' }] })).toEqual(saved);
    const receipt = { previewId: preview.id, previewHash: 'hash', kind: 'supplier_po' as const, appliedAt: '2000-01-01', canonicalEntities: [], links: [], entries: [], counts: { created: 0, found: 0, unmatched: 0, skipped: 0 }, files: [], reconciliation: preview.reconciliation };
    expect(releaseRejectedReview(storage, 'key', saved, { ...expired, receipt })).toEqual(saved);
  });
  it('refuses expiry release when durable storage fails or the operation pointer changed', () => {
    let raw = JSON.stringify(saved);
    const storage = { getItem: () => raw, setItem: () => { throw new Error('storage unavailable'); } };
    expect(() => releaseRejectedReview(storage, 'key', saved, expired)).toThrow('storage unavailable');
    expect(raw).toBe(JSON.stringify(saved));
    expect(() => releaseRejectedReview({ ...storage, setItem: () => {} }, 'key', saved, expired)).toThrow('storage');
    raw = JSON.stringify({ ...saved, operationKey: 'different-key' });
    expect(() => releaseRejectedReview(storage, 'key', saved, expired)).toThrow('pending');
    expect(JSON.parse(raw).operationKey).toBe('different-key');
  });
});
