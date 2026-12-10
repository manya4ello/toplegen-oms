import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { noIdempotencyEffect } from '../common/idempotency-retention';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const unavailable = { status: 'permission_required' } as const;
export type RfqParticipantCorrectionCommand = {
  role: 'requester' | 'endCustomer';
  companyId: string;
  taxId: string;
  reason: string;
  expectedVersion: number;
};
type LinkedCounts = typeof unavailable | { status: 'available'; draft: number; issued: number; unissued: number };
export type RfqParticipantCorrectionImpact = {
  participantsVersion: number;
  routingSnapshotUnchanged: boolean;
  portalRequesterEffect: 'hide_live_rfq' | 'live_rfq_hidden';
  quotations: LinkedCounts;
  salesOrders: LinkedCounts;
};

export function correctionRfqId(value: string): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid('Provide the RFQ identifier.');
  return value.toLowerCase();
}

export function parseParticipantCorrection(input: unknown): RfqParticipantCorrectionCommand {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Provide the correction command.');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some(key => !['role', 'companyId', 'taxId', 'reason', 'expectedVersion'].includes(key))) {
    throw invalid('Supply only role, companyId, taxId, reason and expectedVersion.');
  }
  const { role, companyId, expectedVersion } = value;
  const taxId = typeof value.taxId === 'string' ? value.taxId.trim() : '';
  const reason = typeof value.reason === 'string' ? value.reason.trim() : '';
  if ((role !== 'requester' && role !== 'endCustomer') || typeof companyId !== 'string' || !uuid.test(companyId) ||
    typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= 2147483647 ||
    !taxId || taxId.length > 150 || !reason || reason.length > 2000) {
    throw invalid('Choose one role, an existing card, its exact tax ID, a reason up to 2000 characters and the current participant version.');
  }
  return { role, companyId: companyId.toLowerCase(), taxId, reason, expectedVersion };
}

function invalid(message: string) {
  return noIdempotencyEffect(new BadRequestException({ code: 'RFQ_PARTICIPANT_CORRECTION_INVALID', message }));
}

function object(value: Prisma.JsonValue | undefined) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function relatedIds(value: Prisma.JsonValue, field = 'id') {
  return (Array.isArray(value) ? value : [value]).flatMap(entry => {
    const id = object(entry)?.[field];
    return typeof id === 'string' && uuid.test(id) ? [id.toLowerCase()] : [];
  });
}

function quoteBuyer(companyId: string | null, revisions: Prisma.JsonValue, accepted: Prisma.JsonValue, currentRevisionNo: number) {
  const current = (Array.isArray(revisions) ? revisions : []).map(object).find(revision => revision?.revisionNo === currentRevisionNo);
  const revision = object(object(accepted)?.revision) ?? current;
  const buyer = object(object(revision?.participants)?.buyerPayer)?.companyId;
  return typeof buyer === 'string' && uuid.test(buyer) ? buyer.toLowerCase() : companyId;
}

type DocumentState = {
  status: string;
  documentStatusLegal: string;
  documentIssuedAt: Date | null;
  documentSentAt: Date | null;
  documentAcceptedAt: Date | null;
};
const stateFields = {
  status: true, documentStatusLegal: true, documentIssuedAt: true, documentSentAt: true, documentAcceptedAt: true,
} as const;
const issuedLegalStates = new Set(['issued', 'sent', 'accepted', 'superseded']);
function counts<T extends DocumentState>(documents: T[], released: (doc: T) => boolean): LinkedCounts {
  let draft = 0;
  let issued = 0;
  for (const doc of documents) {
    if (doc.documentIssuedAt || doc.documentSentAt || doc.documentAcceptedAt ||
        issuedLegalStates.has(doc.documentStatusLegal) || released(doc)) issued++;
    else if (doc.status === 'draft' || doc.status === 'pending_approval') draft++;
  }
  return { status: 'available', draft, issued, unissued: documents.length - draft - issued };
}

type RfqEvidence = {
  id: string;
  rfqNo: string;
  linkedQuotationsJson: Prisma.JsonValue;
  participantsVersion: number;
  participantsJson: Prisma.JsonValue;
  portalRequesterBindingJson: Prisma.JsonValue;
};

function revisionWasReleased(value: Prisma.JsonValue | undefined): boolean {
  const revision = object(value);
  return !!revision && (revision.status === 'sent' || revision.status === 'accepted' ||
    (typeof revision.sentAt === 'string' && Number.isFinite(Date.parse(revision.sentAt))));
}

export async function scopedRfqQuotations(db: Prisma.TransactionClient, rfq: Pick<RfqEvidence, 'id' | 'rfqNo' | 'linkedQuotationsJson'>, actor: AuthUser) {
  if (!actor.permissions.includes('quotation.read')) return null;
  const tenantId = actor.tenantId;
  const scope = companyVisibilityWhere(actor);
  const quotedIds = relatedIds(rfq.linkedQuotationsJson);
  const quotations = await db.salesQuotation.findMany({
    where: { tenantId, ...(scope.managerUserId && { requesterCompanyId: { not: null } }),
      OR: [
        { linkedRfqId: rfq.id },
        { linkedRfqId: null, linkedRfqNo: rfq.rfqNo },
        { linkedRfqId: null, linkedRfqNo: null, id: { in: quotedIds } },
      ] },
    select: { id: true, quotationNo: true, requesterCompanyId: true, ...stateFields, sentAt: true, linkedSalesOrderJson: true,
      currentRevisionNo: true, revisionsJson: true, acceptedRevisionJson: true },
  });
  if (!scope.managerUserId) return quotations;
  const quotationParties = (quote: typeof quotations[number]) =>
    [quote.requesterCompanyId, quoteBuyer(quote.requesterCompanyId, quote.revisionsJson, quote.acceptedRevisionJson, quote.currentRevisionNo)];
  const companyIds = quotations.flatMap(quote => quotationParties(quote).filter((id): id is string => !!id));
  const visibleCompanies = new Set(companyIds.length ? (await db.crmCompany.findMany({
    where: { tenantId, ...scope, id: { in: [...new Set(companyIds)] } },
    select: { id: true },
  })).map(company => company.id) : []);
  return quotations.filter(quote => quotationParties(quote).every(id => id && visibleCompanies.has(id)));
}

export async function rfqParticipantCorrectionImpact(
  db: Prisma.TransactionClient,
  rfq: RfqEvidence,
  actor: AuthUser,
): Promise<RfqParticipantCorrectionImpact> {
  const tenantId = actor.tenantId;
  const scope = companyVisibilityWhere(actor);
  const quotations = await scopedRfqQuotations(db, rfq, actor);
  const visibleQuotes = quotations ?? [];
  const quotationIds = visibleQuotes.map(quote => quote.id);
  const quotationNumbers = visibleQuotes.map(quote => quote.quotationNo);
  const reverseOrderIds = visibleQuotes.flatMap(quote => relatedIds(quote.linkedSalesOrderJson));
  const orders = actor.permissions.includes('sales_order.read') ? await db.salesOrder.findMany({
    where: { tenantId, ...(scope.managerUserId && { company: { is: { tenantId, ...scope } } }),
      OR: [
        { documentaryLink: { is: { tenantId, rfqId: rfq.id, OR: [{ quotationId: null }, { quotationId: { in: quotationIds } }] } } },
        { linkedRfqNo: rfq.rfqNo },
        { linkedQuotationId: { in: quotationIds } },
        { linkedQuotationId: null, linkedQuotationNo: { in: quotationNumbers } },
        { linkedQuotationId: null, linkedQuotationNo: '', id: { in: reverseOrderIds } },
      ] },
    select: { ...stateFields },
  }) : null;
  return { participantsVersion: rfq.participantsVersion, routingSnapshotUnchanged: !!rfq.participantsJson,
    portalRequesterEffect: rfq.portalRequesterBindingJson ? 'live_rfq_hidden' : 'hide_live_rfq',
    quotations: quotations ? counts(visibleQuotes, doc => !!doc.sentAt || ['sent', 'accepted', 'converted'].includes(doc.status) ||
      revisionWasReleased(object(doc.acceptedRevisionJson)?.revision) ||
      (Array.isArray(doc.revisionsJson) && doc.revisionsJson.some(revisionWasReleased))) : unavailable,
    salesOrders: orders ? counts(orders, () => false) : unavailable,
  };
}
