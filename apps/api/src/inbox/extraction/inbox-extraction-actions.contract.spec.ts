import { randomUUID } from 'node:crypto';
import * as contract from './inbox-extraction-actions.contract';
import {
  parseExtractionActionPrepare,
  parseExtractionActionLookup,
} from './inbox-extraction-actions.contract';

const create = () => ({
  operationId: randomUUID(),
  reviewId: randomUUID(),
  expectedGeneration: 1,
  expectedSourceHash: 'a'.repeat(64),
  expectedOriginalHash: 'b'.repeat(64),
  expectedReviewRevision: 2,
  expectedCounterpartyRevision: 1,
  items: [{ originalItemId: randomUUID(), expectedRevision: 1 }],
  kind: 'rfq.create',
  operatorInput: {
    responsibleUserId: randomUUID(),
    responsibleRoleCode: 'sales_manager',
    nextAction: ' Source the reviewed items ',
    sourceNotes: 'Reviewed incoming request',
  },
});
describe('Extraction actions strict U1 contract', () => {
  it('U6 requires one mention, explicit supplier purchase semantics and exact old link price/currency', () => {
    const value = { ...create(), kind: 'supplier_price.update',
      operatorInput: { priceRole: 'supplier_purchase', reason: 'Reviewed price' },
      target: { id: randomUUID(), updatedAt: '2026-10-23T00:00:00.000Z', lastKnownPrice: '999999999999.999999', currencyCode: 'EUR' } };
    expect(parseExtractionActionPrepare(value)).toEqual(value);
    for (const priceRole of ['unknown', 'customer_sale', undefined])
      expect(() => parseExtractionActionPrepare({ ...value, operatorInput: { ...value.operatorInput, priceRole } })).toThrow();
    for (const lastKnownPrice of ['-1', '1000000000000', '1.1234567', 'NaN'])
      expect(() => parseExtractionActionPrepare({ ...value, target: { ...value.target, lastKnownPrice } })).toThrow();
    expect(() => parseExtractionActionPrepare({ ...value, items: [...value.items, { originalItemId: randomUUID(), expectedRevision: 1 }] })).toThrow();
  });
  it('accepts only explicit native input and retained original revisions', () => {
    expect(parseExtractionActionPrepare(create())).toMatchObject({
      kind: 'rfq.create',
      operatorInput: { nextAction: 'Source the reviewed items' },
    });
  });
  it.each(['Operator annotation', '', '  Operator annotation  '])('preserves optional RFQ notes %p separately from source notes', (notes) => {
    const value = create();
    const parsed = parseExtractionActionPrepare({
      ...value, operatorInput: { ...value.operatorInput, notes },
    });
    expect(parsed).toMatchObject({ kind: 'rfq.create', operatorInput: {
      notes, sourceNotes: value.operatorInput.sourceNotes,
    } });
  });
  it('keeps omitted RFQ notes absent for the native legacy fallback', () => {
    expect(parseExtractionActionPrepare(create()).operatorInput).not.toHaveProperty('notes');
  });
  it.each([null, 42, false, {}, []])('rejects invalid optional RFQ notes %#', (notes) => {
    const value = create();
    expect(() => parseExtractionActionPrepare({
      ...value, operatorInput: { ...value.operatorInput, notes },
    })).toThrow();
  });
  it('accepts quotation creation with explicit customer selling prices', () => {
    const draft = create();
    const value = { ...draft, kind: 'quotation.create', operatorInput: {
      responsibleUserId: randomUUID(), validUntil: '2026-12-20', currencyCode: 'EUR',
      sellingPrices: [{ originalItemId: draft.items[0]!.originalItemId, unitPrice: '1.25', reason: 'Reviewed' }],
      incoterm: 'DAP', paymentTerms: 'Net 30', notes: '', linkedRfqId: null,
    } };
    expect(parseExtractionActionPrepare(value)).toMatchObject(value);
  });
  it.each(['rfq.confirm'])(
    'does not advertise %s',
    (kind) => {
      expect(() =>
        parseExtractionActionPrepare({ ...create(), kind }),
      ).toThrow();
    },
  );
  it('rejects modified facts, implicit product selections and duplicate mentions', () => {
    const value = create();
    expect(() =>
      parseExtractionActionPrepare({
        ...value,
        items: [...value.items, ...value.items],
      }),
    ).toThrow();
    expect(() =>
      parseExtractionActionPrepare({
        ...value,
        items: [{ ...value.items[0], quantity: 2 }],
      }),
    ).toThrow();
    expect(() =>
      parseExtractionActionPrepare({
        ...value,
        operatorInput: { ...value.operatorInput, productId: randomUUID() },
      }),
    ).toThrow();
    expect(() =>
      parseExtractionActionPrepare({ ...value, confirmed: true }),
    ).toThrow();
  });
  it('requires exact add target identity/version/ordered line anchors', () => {
    const value = {
      ...create(),
      kind: 'rfq.add',
      operatorInput: {},
      target: {
        id: randomUUID(),
        updatedAt: '2026-10-12T00:00:00.000Z',
        linesHash: 'c'.repeat(64),
        lineIds: [randomUUID()],
      },
    };
    expect(parseExtractionActionPrepare(value)).toEqual(value);
    expect(() =>
      parseExtractionActionPrepare({
        ...value,
        target: { ...value.target, lineIds: undefined },
      }),
    ).toThrow();
    expect(() =>
      parseExtractionActionPrepare({
        ...value,
        target: { ...value.target, expectedLineCount: 1 },
      }),
    ).toThrow();
  });
  it('lookup contains exactly one recovery identity and no write payload', () => {
    const operationId = randomUUID();
    expect(parseExtractionActionLookup({ operationId })).toEqual({
      operationId,
    });
    expect(() =>
      parseExtractionActionLookup({ operationId, actionId: randomUUID() }),
    ).toThrow();
    expect(() =>
      parseExtractionActionLookup({ operationId, confirmed: true }),
    ).toThrow();
    expect(() => parseExtractionActionLookup({})).toThrow();
  });
});

describe('U2 canonical create and exact confirmation contract', () => {
  const product = () => ({ ...create(), kind: 'product.create',
    proposal: { id: randomUUID(), expectedRevision: 1 },
    operatorInput: { defaultName: 'Explicit product', baseUom: 'PCS', isActive: true,
      internalCode: '', manufacturerPartNumber: null, brand: '', manufacturer: '',
      category: '', description: '', tracksSerial: false, tracksBatch: false },
  });
  it('prepares one explicitly chosen active product proposal with native fields', () => {
    expect(parseExtractionActionPrepare(product())).toMatchObject({ kind: 'product.create' });
  });
  it('prepares company source evidence without fabricating contacts or channels', () => {
    const value = { ...create(), kind: 'company.create', items: [],
      proposal: { id: randomUUID(), expectedRevision: 1 }, expectedSenderHash: 'c'.repeat(64),
      operatorInput: { legalName: 'Legal', displayName: 'Display', roles: ['customer'],
        isActive: true, countryCode: '', taxId: '', manager: '', city: '' } };
    expect(parseExtractionActionPrepare(value)).toEqual(value);
    expect(() => parseExtractionActionPrepare({ ...value, operatorInput: {
      ...value.operatorInput, senderEmail: 'sender@example.invalid' } })).toThrow();
  });
  it('confirmation contains only immutable identity, stable UUID and explicit true', () => {
    const confirm = (contract as any).parseExtractionActionConfirm;
    const value = { actionId: randomUUID(), operationId: randomUUID(),
      preparedHash: 'a'.repeat(64), confirmed: true };
    expect(confirm(value)).toEqual(value);
    for (const extra of [{ confirmed: false }, { operatorInput: {} }, { quantity: 3 }])
      expect(() => confirm({ ...value, ...extra })).toThrow();
  });
  it('U2 R2 canonicalizes accepted UUID casing before prepare, confirm and recovery identity hashes', () => {
    const value = product();
    const upper = { ...value, operationId: value.operationId.toUpperCase(), reviewId: value.reviewId.toUpperCase(),
      proposal: { ...value.proposal, id: value.proposal.id.toUpperCase() },
      items: value.items.map((item) => ({ ...item, originalItemId: item.originalItemId.toUpperCase() })) };
    expect(parseExtractionActionPrepare(upper)).toEqual(parseExtractionActionPrepare(value));
    const confirm = { actionId: randomUUID(), operationId: randomUUID(), preparedHash: 'a'.repeat(64), confirmed: true };
    expect(contract.parseExtractionActionConfirm({ ...confirm, actionId: confirm.actionId.toUpperCase(), operationId: confirm.operationId.toUpperCase() }))
      .toEqual(confirm);
    expect(parseExtractionActionLookup({ actionId: confirm.actionId.toUpperCase() })).toEqual({ actionId: confirm.actionId });
    expect(parseExtractionActionLookup({ operationId: confirm.operationId.toUpperCase() })).toEqual({ operationId: confirm.operationId });
  });
  it('U2 R2 preserves exactly one explicit selected product item', () => {
    const value = product();
    expect(() => parseExtractionActionPrepare({ ...value, items: [] })).toThrow();
    expect(() => parseExtractionActionPrepare({ ...value, items: [...value.items, { ...value.items[0], originalItemId: randomUUID() }] })).toThrow();
  });
});


describe('U5 strict sales order controlled actions', () => {
  function salesOrder() {
    const base = create();
    return { ...base, kind: 'sales_order.create', operatorInput: {
      responsibleUserId: randomUUID(), currencyCode: 'EUR', sourceType: 'contract', sourceReference: 'CUSTOMER-ORDER-1',
      sourceIssuedAt: '2026-10-23', promisedDate: '2026-11-01', paymentTerms: 'Net 30', incoterm: 'EXW', notes: '',
      sellingPrices: [{ originalItemId: base.items[0].originalItemId, unitPrice: '100.25', reason: 'Explicit selling price' }],
      approvalContext: { decision: 'approved', reason: 'Reviewed customer commitment' },
    } };
  }
  it('accepts separately selected selling prices and own approval decision', () => {
    expect(parseExtractionActionPrepare(salesOrder())).toMatchObject({ kind: 'sales_order.create' });
  });
  it.each(['historicalFacts', 'trustedCustomerPoImport', 'approvedByUserId', 'sourceDocumentHash'])('rejects caller authority %s', key => {
    const command = salesOrder();
    expect(() => parseExtractionActionPrepare({ ...command, operatorInput: { ...command.operatorInput, [key]: randomUUID() } })).toThrow();
  });
  it('rejects customer PO bypass, imported approver and implicit approval', () => {
    const c = salesOrder();
    for (const change of [{ sourceType: 'customer_purchase_order' }, { approvalContext: undefined },
      { approvalContext: { decision: 'approved', reason: 'test', approvedByUserId: randomUUID() } }])
      expect(() => parseExtractionActionPrepare({ ...c, operatorInput: { ...c.operatorInput, ...change } })).toThrow();
  });
  it('append accepts only exact version/hash and its own delta fields', () => {
    const c = salesOrder();
    const input = { currencyCode: 'EUR', sellingPrices: c.operatorInput.sellingPrices, approvalContext: c.operatorInput.approvalContext };
    const target = { id: randomUUID(), updatedAt: '2026-10-23T00:00:00.000Z', snapshotHash: 'd'.repeat(64) };
    expect(parseExtractionActionPrepare({ ...c, kind: 'sales_order.add', operatorInput: input, target })).toMatchObject({ target });
    expect(() => parseExtractionActionPrepare({ ...c, kind: 'sales_order.add', operatorInput: input })).toThrow();
    expect(() => parseExtractionActionPrepare({ ...c, kind: 'sales_order.add', operatorInput: c.operatorInput, target })).toThrow();
  });
});
