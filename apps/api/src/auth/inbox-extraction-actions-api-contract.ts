import { z } from 'zod';
import { prepareSchema, lookupSchema, confirmSchema } from '../inbox/extraction/inbox-extraction-actions.contract';
import { originalItem } from '../inbox/extraction/inbox-extraction-review-snapshot';
import { reviewStateSchema, entityProposalPayloadSchema } from '../inbox/extraction/inbox-extraction-review.types';

const s = z.string();
const n = z.number();
const b = z.boolean();
const count = n.int().nonnegative();
const hash = s.regex(/^[a-f0-9]{64}$/);
const id = s; // Native quotation revision/line IDs can be pending/reviewed opaque IDs.
const obj = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
const arr = <T extends z.ZodType>(schema: T) => z.array(schema);
const source = obj({ threadId: id, messageId: id, jobId: id, generation: count,
  sourceHash: hash, sourceSchemaVersion: count.nullable(), provenance: s, originalSnapshotHash: hash });
const review = obj({ id, revision: count, counterpartyRevision: count });
const sourceLinks = obj({ reviewId: id, threadId: id.optional(), messageId: id.optional(),
  proposalId: id.optional(), originalItemIds: arr(id) });
const proposal = obj({ id, kind: z.enum(['product', 'company']), originalItemId: id.nullable(),
  revision: count, payload: entityProposalPayloadSchema });
const items = arr(obj({ original: originalItem.extend({
  sourceEvidence: originalItem.shape.sourceEvidence.nullable(),
  matchingReceipt: originalItem.shape.matchingReceipt.nullable(),
}).strict(), reviewed: reviewStateSchema.shape.items.element }));
const target = obj({ id, updatedAt: s, linesHash: hash, headerHash: hash, lineIds: arr(id),
  revisionId: id.optional(), revisionNo: count.optional(), baseSnapshotHash: hash.optional(), snapshotHash: hash.optional() });
const base = { schemaVersion: z.literal(1), source, review, items };
const nativeLine = obj({ originalItemId: id, productId: id, requestedText: s, quantity: s, uom: s });
const nativeBase = { requesterCompanyId: id, requesterContactId: id.nullable(), lines: arr(nativeLine) };
const approval = obj({ decision: z.enum(['approved', 'not_required']), reason: s });
const scopeSource = obj({ sourceType: s.optional(), sourceReference: s.nullable().optional(),
  actionId: id.optional(), operationId: id.optional(), preparedHash: hash.optional(),
  source: source.optional(), review: review.optional(), originalItemIds: arr(id).optional() });
const authorizationScope = obj({ kind: z.enum(['initial', 'append']), decision: z.enum(['approved', 'not_required']),
  reason: s, actorUserId: id.nullable(), actorName: s.nullable(), at: s.nullable(), source: scopeSource.nullable(),
  lineIds: arr(id), amount: s, currencyCode: s, beforeSnapshotHash: hash.nullable(), afterSnapshotHash: hash });
const commitment = obj({ currencyCode: s, paymentTerms: s, incoterm: s, totalAmount: s,
  lines: arr(obj({ id, productId: id.nullable(), requestedText: s, productName: s.nullable(), quantity: n,
    uom: s, unitPrice: s, lineTotal: s })) });
const soLine = nativeLine.extend({ quantity: n, unitPrice: n, sellingPriceReason: s }).strict();
const soTarget = obj({ id, updatedAt: s, snapshotHash: hash });
const soCommand = obj({ kind: z.enum(['sales_order.create', 'sales_order.add']), customerCompanyId: id,
  currencyCode: s, approvalContext: approval, responsibleUserId: id.optional(), sourceType: s.optional(),
  sourceReference: s.optional(), sourceIssuedAt: s.nullable().optional(), paymentTerms: s.optional(),
  incoterm: s.optional(), promisedDate: s.optional(), notes: s.optional(), target: soTarget.optional(), lines: arr(soLine) });
const soInput = obj({ customerCompanyId: id, customerCompanyName: s, responsibleUserId: id, responsibleUser: s,
  currencyCode: s, paymentTerms: s, incoterm: s, sourceType: s, sourceReference: s,
  sourceIssuedAt: s.nullable().optional(), approvalContext: approval, promisedDate: s.optional(),
  notes: s.optional(), lines: arr(soLine) });
const soEffects = obj({ status: z.literal('draft'), currencyCode: s, before: commitment.nullable(), added: commitment,
  totalAmount: s, initialAuthorizationScopes: arr(authorizationScope), approvalDecision: approval,
  approvalActor: obj({ id, name: s }), demandCreated: z.literal(false), receivableCreated: z.literal(false), stockMoved: z.literal(false) });
const price = obj({ price: s.nullable(), currencyCode: s.nullable() });
const priceTarget = obj({ id, updatedAt: s, lastKnownPrice: s.nullable(), currencyCode: s.nullable() });
const priceCommand = obj({ productId: id, supplierCompanyId: id, target: priceTarget, price: s, currencyCode: s, reason: s });
const pricePreview = obj({ target: priceTarget, version: hash, before: price, after: price });

// Native quotation snapshots are deliberately enumerated down to lines, pricing,
// VAT, participants and approvals. No arbitrary JSON object makes these contracts pass.
const vat = obj({ basis: s, ruleId: id.nullable(), label: s, ratePct: n, resolvedAt: s });
const participants = obj({ schemaVersion: z.literal(1), scheme: s,
  ...Object.fromEntries(['dealer', 'endCustomer', 'quoteRecipient', 'buyerPayer', 'shipTo', 'pricingParty']
    .map(key => [key, obj({ companyId: id, name: s })])) });
const layout = z.union([obj({ type: z.literal('product'), lineId: id }),
  obj({ type: z.enum(['section', 'note']), id, text: s })]);
const pricingRule = obj({ ruleId: id, ruleName: s, scopeType: s, ruleType: s, ruleValue: s, computedMarkupPct: n });
const supplierTier = obj({ fromQuantity: s, unitPrice: s });
const tierBasis = obj({ schedule: obj({ mode: z.enum(['all_units', 'graduated']), tiers: arr(supplierTier) }),
  quantity: s, appliedTier: supplierTier, nextTier: supplierTier.nullable(), lineTotal: s, effectiveUnitPrice: s,
  currency: s, baseCurrency: s, fxRate: s, baseLineTotal: s });
const award = obj({ tierPricingBasis: tierBasis.nullish(), awardId: id.nullable(), demandGroupId: id.nullable(), demandItemId: id.nullable(),
  offerId: id.nullable(), offerNo: s.nullable(), offerLineId: id.nullable(), supplierCompanyId: id.nullable(),
  supplierName: s.nullable(), supplierReference: s.nullable(), awardedQuantity: s.nullable(), nativeCurrency: s.nullable(),
  nativeUnitCost: s.nullable(), baseCurrency: s.nullable(), baseUnitCost: s.nullable(), quotationCurrency: s,
  quotationUnitCost: s.nullable(), nativeToBaseFxRate: s.nullable(), nativeToBaseFxSource: s.nullable(),
  nativeToBaseFxCapturedAt: s.nullable(), baseToQuotationFxRate: s, baseToQuotationFxSource: s,
  baseToQuotationFxCapturedAt: s, supplierValidUntil: s.nullable() });
const pricingBasis = obj({ source: s, capturedAt: s, quotationCurrency: s, quotationUnitCost: s.nullable(),
  plannedUnitPrice: s, quotedQuantity: s, uom: s, productName: s.nullable(), appliedRule: pricingRule.nullable(),
  appliedMarkupPct: n.nullable(), plannedMarginPct: n.nullable(), plannedMarginAmount: s.nullable(), awards: arr(award).nullable() });
const quotationLine = obj({ id, rfqLineId: id.nullable().optional(), productId: id.optional(), requestedText: s,
  productName: s.nullable(), quantity: n.nullable(), requiresExplicitPrice: z.literal(true).optional(), uom: s, costPrice: s.nullable(), unitPrice: s, lineTotal: s,
  marginBand: s.nullable(), marginPct: n.nullable().optional(), floorBreached: b.optional(), overridePrice: s.optional(),
  overrideBy: s.optional(), overrideReason: s.optional(), waterfall: arr(obj({ label: s, type: s, value: n,
    runningTotal: n, detail: s.optional() })).optional(), moqWarning: s.optional(), alternativeProductName: s.nullable().optional(),
  isSubstitution: b.optional(), pricingBasisSource: s.optional(), pricingBasisSnapshot: pricingBasis.optional() });
const revision = obj({ participants: participants.nullable().optional(), revisionId: id, revisionNo: count, status: s,
  createdAt: s, sentAt: s.nullable(), currencyCode: s, exchangeRateAtQuote: s.nullable(), validUntil: s,
  incoterm: s, paymentTerms: s, subtotal: s, totalAmount: s, vat: vat.optional(), lines: arr(quotationLine),
  notOfferedLines: arr(obj({ rfqLineId: id, requestedText: s, reason: s })).optional(), layoutRows: arr(layout).optional() });
const person = obj({ userId: id, login: s, displayName: s });
const quotationApproval = obj({ revisionId: id, revisionNo: count, revisionSnapshotHash: hash, state: s,
  requestedBy: person, requestedAt: s, reasonSnapshot: s, policySnapshot: obj({ approvalRequired: b, approvalReason: s,
    currencyCode: s, totalAmount: s, watchLinesCount: count, thinLinesCount: count }),
  decidedBy: person.optional(), decidedAt: s.optional(), decisionReason: s.optional() });
const legal = obj({ documentStatusLegal: s, documentIssuedAt: s.optional(), documentSentAt: s.optional(),
  documentAcceptedAt: s.optional(), documentAcceptedBy: s.optional(), documentAcceptanceMethod: s.optional() });
const quotationHeader = obj({ id, quotationNo: s, status: s, currentRevisionNo: count, requesterCompanyName: s,
  requesterCompanyId: id.optional(), responsibleUser: s, currencyCode: s, totalAmount: s, validUntil: s,
  linkedRfqNo: s.nullable(), documentLegalStatus: legal.optional(), linkedRfqId: id.nullable(), vatRuleId: id.nullable().optional(),
  notes: s, approvalRequired: b, approvalState: s, approval: quotationApproval.nullable().optional(), customerMessage: s });
const quotationDraft = obj({ participantsVersion: count.optional(), quotation: quotationHeader, revisions: arr(revision),
  linkedSalesOrder: obj({ id, orderNo: s, status: s }).nullable(), timeline: arr(obj({ at: s, label: s, actor: s })) });
const pricing = obj({ subtotal: s, totalAmount: s, vat, vatAmount: s, grandTotal: s, watchLinesCount: count,
  thinLinesCount: count, approvalRequired: b, approvalReason: s, recommendedAction: s,
  lines: arr(obj({ lineId: id, requestedText: s, unitPrice: s, lineTotal: s, marginBand: s.nullable(),
    costBaseline: s.nullable(), marginPercent: n.nullable() })) });
const quotationEffects = obj({ quotation: obj({ operation: z.enum(['create', 'append']), status: z.literal('draft'),
  revisionId: id, revisionNo: count, lineCount: count, retainedLineIds: arr(id), layoutRows: arr(layout) }), pricing,
  handoff: obj({ operation: s, fromUserId: id.optional(), toUserId: id.optional() }), linkedRfqId: id.nullable() });
const quotationTarget = obj({ id, revisionId: id, revisionNo: count, baseSnapshotHash: hash });
const quotationCommand = obj({ kind: z.enum(['quotation.create', 'quotation.add']), requesterCompanyId: id,
  currencyCode: s, lines: arr(nativeLine.extend({ quantity: n, customerPrice: obj({ unitPrice: n, reason: s }) }).strict()),
  responsibleUserId: id.optional(), validUntil: s.optional(), incoterm: s.optional(), paymentTerms: s.optional(),
  notes: s.optional(), linkedRfqId: id.nullable().optional(), target: quotationTarget.optional() });
const quotationPreview = obj({ draft: quotationDraft, target: target.nullable(), responsible: obj({ id, displayName: s }).nullable(),
  basisHash: hash, effects: quotationEffects });
const rfqCreateEffects = obj({ rfq: obj({ operation: z.literal('create'), status: z.literal('new'), lineCount: count }),
  thread: obj({ operation: z.literal('link_primary_rfq'), id }), capture: obj({ operation: z.literal('link_primary_rfq'), id, version: count }),
  task: obj({ operation: z.literal('update'), id, updatedAt: s, status: z.enum(['waiting', 'open']), responsibleUserId: id,
    responsibleRoleCode: s, nextAction: s, sourceNotes: s, targetResponseAt: s.nullable() }),
  handoff: obj({ operation: z.enum(['none', 'create_pending']), fromUserId: id, toUserId: id, toRoleCode: s }), sourceLinks });
const rfqAddEffects = obj({ rfq: obj({ operation: z.literal('append'), id, beforeLineCount: count,
  afterLineCount: count, retainedLineIds: arr(id) }), sourceLinks });

const preparedBranches = prepareSchema.options.map(option => {
  const kind = option.shape.kind.value;
  const operatorInput = option.shape.operatorInput;
  const common = { ...base, kind: z.literal(kind), operatorInput };
  if (kind === 'product.create' || kind === 'company.create') return obj({ ...common, counterparty: z.null(),
    nativeInput: operatorInput, target: z.null(), proposal, expectedSenderHash: hash.nullable(),
    effects: obj({ canonical: obj({ operation: z.literal('create'), entityType: z.enum(['product', 'company']),
      lifecycleStatus: s.optional(), roles: arr(s).optional() }), audit: obj({ action: s }), sourceLinks }) });
  const shared = { ...common, counterparty: reviewStateSchema.shape.counterparty, target: target.nullable() };
  if (kind === 'sales_order.create' || kind === 'sales_order.add') return obj({ ...shared,
    nativeInput: obj({ ...nativeBase, salesOrderCommand: soCommand,
      salesOrderPreview: obj({ target: soTarget.nullable(), input: soInput, effects: soEffects }) }),
    effects: soEffects.extend({ sourceLinks }).strict() });
  if (kind === 'quotation.create' || kind === 'quotation.add') return obj({ ...shared,
    nativeInput: obj({ ...nativeBase, quotationCommand, quotationPreview }), effects: quotationEffects.extend({ sourceLinks }).strict() });
  if (kind === 'supplier_price.update') return obj({ ...shared,
    nativeInput: obj({ ...nativeBase, supplierPriceCommand: priceCommand, supplierPricePreview: pricePreview }),
    effects: obj({ before: price, after: price, priceRole: z.literal('supplier_purchase'), productId: id, supplierCompanyId: id, linkId: id }) });
  if (kind === 'rfq.create') return obj({ ...shared,
    nativeInput: obj({ ...nativeBase, ...option.shape.operatorInput.shape,
      incotermCode: s.nullable(), incotermPlace: s.nullable() }), effects: rfqCreateEffects });
  return obj({ ...shared, nativeInput: obj(nativeBase), effects: rfqAddEffects });
});
const prepared = z.union(preparedBranches);
const receiptBase = { schemaVersion: z.literal(1), actionId: id, kind: s, operationId: id, preparedHash: hash,
  source, review, auditEventId: id, committedAt: s };
const receipts = prepareSchema.options.map(option => {
  const kind = option.shape.kind.value;
  const common = { ...receiptBase, kind: z.literal(kind) };
  if (kind === 'product.create' || kind === 'company.create') return obj({ ...common,
    canonical: obj({ entityType: z.literal(kind === 'product.create' ? 'product' : 'company'), id }), proposal });
  const business = { ...common, originalItemIds: arr(id), beforeVersion: s.nullable(), afterVersion: s };
  if (kind === 'supplier_price.update') return obj({ ...business,
    canonical: obj({ entityType: z.literal('supplier_product_link'), id }), productId: id, before: price, after: price });
  if (kind.startsWith('sales_order.')) return obj({ ...business,
    canonical: obj({ entityType: z.literal('sales_order'), id, orderNo: s }), lineIds: arr(id), addedLineIds: arr(id),
    authorizationScopes: arr(authorizationScope).optional() });
  if (kind.startsWith('quotation.')) return obj({ ...business,
    canonical: obj({ entityType: z.literal('quotation'), id, quotationNo: s }), lineIds: arr(id), addedLineIds: arr(id),
    revisionId: id, revisionNo: count });
  return obj({ ...business, canonical: obj({ entityType: z.literal('rfq'), id, rfqNo: s }), lineIds: arr(id), addedLineIds: arr(id) });
});
const envelope = { schemaVersion: z.literal(1), actionId: id, operationId: id, preparedHash: hash,
  createdAt: s, expiresAt: s, eligibility: obj({ eligible: b, reason: s.nullable() }) };
export const inboxExtractionActionResponseSchema = z.union([
  obj({ ...envelope, status: z.literal('prepared'), prepared, receipt: z.null(), committedAt: z.null() }),
  obj({ ...envelope, status: z.literal('applied'), prepared, receipt: z.union(receipts), committedAt: s }),
  obj({ ...envelope, status: z.literal('expired'), prepared: z.null(), receipt: z.null(), committedAt: z.null(), payloadMinimized: z.literal(true) }),
  obj({ schemaVersion: z.literal(1), status: z.literal('withheld'), reason: z.literal('current_action_access_required') }),
  obj({ schemaVersion: z.literal(1), status: z.literal('not_observed'), acknowledgement: z.literal('unknown') }),
]);
// Nest built-in errors and structured native/action errors share this bounded envelope.
export const inboxExtractionActionErrorSchema = obj({ code: s.optional(), message: z.union([s, arr(s)]).optional(),
  statusCode: count.optional(), error: s.optional(), requestId: s.optional(), operationId: id.nullable().optional(),
  missingPermissions: arr(s).optional(), userRoles: arr(s).optional(),
  acknowledgement: z.literal('unknown').nullable().optional(), issues: arr(obj({ field: s, message: s.optional(), code: s.optional() })).optional() })
  .refine(value => value.code !== undefined || value.message !== undefined, 'An error has a code or message');

function jsonSchema(schema: z.ZodType) {
  // io:input preserves pre-transform UUID/string constraints; never use
  // unrepresentable:'any', which would silently turn a strict branch into {}.
  const { $schema: _dialect, ...result } = z.toJSONSchema(schema, { io: 'input' });
  return result;
}
export function inboxExtractionActionSchemas() {
  return {
    InboxExtractionActionPrepare: { ...jsonSchema(prepareSchema),
      description: 'Nine strict action kinds. Item IDs, selling-price item IDs and target line IDs must each be unique after UUID normalization; selling prices cover exactly the selected items. These cross-field constraints are enforced by the shared parser/service. Trimmed required text must be nonblank. Monetary values are decimal strings, never inferred supplier-to-customer prices.' },
    InboxExtractionActionLookup: jsonSchema(lookupSchema),
    InboxExtractionActionConfirm: jsonSchema(confirmSchema),
    InboxExtractionActionResponse: jsonSchema(inboxExtractionActionResponseSchema),
    InboxExtractionActionError: { ...jsonSchema(inboxExtractionActionErrorSchema), anyOf: [{ required: ['code'] }, { required: ['message'] }] },
  };
}
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const content = (name: string) => ({ 'application/json': { schema: ref(name) } });
export function inboxExtractionActionPaths() {
  const basePath = '/api/v1/inbox/{threadId}/messages/{messageId}/extraction/actions';
  const parameters = ['threadId', 'messageId'].map(name => ({ name, in: 'path', required: true, schema: { type: 'string' } }));
  const description = 'Tenant employee session/PAT/OAuth only; portal credentials refused. Current tenant, mailbox, CRM, action-specific and pricing authority are rechecked. No AI/provider calls or automatic business action. Prepare records an exact durable intent; confirm requires confirmed:true and commits native effect, audit and receipt atomically. Preserve separate caller-owned operation UUIDs and exact payloads. After unknown acknowledgement recover by GET; not_observed does not prove rollback. Never retry automatically; explicit replay uses the same operation UUID and payload. No Idempotency-Key semantics.';
  const errors = Object.fromEntries([400, 401, 403, 404, 409, 503].map(status => [String(status), {
    description: status === 409 ? 'Current source, target, preview or operation identity conflict; recover through GET' : status === 503
      ? 'Persistence acknowledgement may be unknown; retain operation identity and read GET' : 'Strict input or current authority/resource error',
    content: content('InboxExtractionActionError'),
  }]));
  const mutation = (operationId: string, schema: string) => ({ operationId, description,
    'x-required-permissions': ['inbox.read', 'products.read', 'inbox.write'],
    'x-conditional-permissions': ['Current native action read/write permissions, CRM visibility and pricing permissions'], parameters,
    'x-action-permissions': {
      'product.create': ['products.read', 'products.write'],
      'company.create': ['companies.read', 'companies.write'],
      'rfq.create': ['rfq.read', 'rfq.write', 'companies.read'],
      'rfq.add': ['rfq.read', 'rfq.write', 'companies.read'],
      'quotation.create': ['quotation.read', 'quotation.manage', 'companies.read'],
      'quotation.add': ['quotation.read', 'quotation.manage', 'companies.read'],
      'sales_order.create': ['sales_order.read', 'sales_order.manage', 'companies.read'],
      'sales_order.add': ['sales_order.read', 'sales_order.manage', 'companies.read'],
      'supplier_price.update': ['products.read', 'products.write', 'companies.read', 'pricing.cost.read', 'pricing.supplier_terms.read'],
    },
    requestBody: { required: true, content: content(schema) },
    responses: { '201': { description: 'Durable prepared/applied intent or current-authority projection', content: content('InboxExtractionActionResponse') }, ...errors } });
  return {
    [basePath]: { get: { operationId: 'getInboxExtractionAction', description,
      'x-required-permissions': ['inbox.read', 'products.read'],
      'x-query-schema': ref('InboxExtractionActionLookup'),
      parameters: [...parameters, ...['actionId', 'operationId'].map(name => ({ name, in: 'query', required: false,
        description: 'Exactly one selector; unknown or repeated query fields are rejected.',
        schema: name === 'operationId' ? { type: 'string', format: 'uuid' }
          : { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' } }))],
      responses: { '200': { description: 'Current projection, minimized expiration or unknown acknowledgement', content: content('InboxExtractionActionResponse') }, ...errors } } },
    [`${basePath}/prepare`]: { post: mutation('prepareInboxExtractionAction', 'InboxExtractionActionPrepare') },
    [`${basePath}/confirm`]: { post: mutation('confirmInboxExtractionAction', 'InboxExtractionActionConfirm') },
  };
}
