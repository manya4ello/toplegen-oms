import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { effectivePromisedDate, salesOrderPromiseFields } from '../sales-orders/sales-order-promise';
import type { DraftSelectors } from './email-draft-generator';

export const DRAFT_ENTITY_PERMISSIONS = { rfq: 'rfq.read', quotation: 'quotation.read', sales_order: 'sales_order.read', supplier_inquiry: 'purchase_order.read', claim: 'claim.read' } as const;
export type EmailDraftInput = DraftSelectors & { entityType: keyof typeof DRAFT_ENTITY_PERMISSIONS; entityId: string; recipient: string; senderIdentityId: string; revisionId?: string; revisionNo?: number; revisionSnapshotHash?: string; selectedText?: string; threadId?: string };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function parseEmailDraftInput(input: unknown): EmailDraftInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Invalid draft input');
  const v = input as Record<string, unknown>;
  const allowed = ['entityType','entityId','recipient','senderIdentityId','revisionId','revisionNo','revisionSnapshotHash','selectedText','threadId','lang','intent','tone','persona'];
  if (Object.keys(v).some(k => !allowed.includes(k)) || !Object.hasOwn(DRAFT_ENTITY_PERMISSIONS, String(v.entityType)) || !uuid.test(String(v.entityId)) || typeof v.recipient !== 'string' || v.recipient.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v.recipient) || typeof v.senderIdentityId !== 'string' || !v.senderIdentityId || v.senderIdentityId.length > 200 ||
    !['ru','en','he'].includes(String(v.lang)) || !['reply','request_information','follow_up','send_document'].includes(String(v.intent)) || !['neutral','friendly','formal'].includes(String(v.tone)) || !['sales','procurement','claims'].includes(String(v.persona)) ||
    (v.threadId !== undefined && !uuid.test(String(v.threadId))) || (v.selectedText !== undefined && (typeof v.selectedText !== 'string' || v.selectedText.length > 1200))) throw new BadRequestException('Invalid draft selectors');
  if (v.entityType === 'quotation' && (typeof v.revisionId !== 'string' || !Number.isSafeInteger(v.revisionNo) || !/^[a-f0-9]{64}$/.test(String(v.revisionSnapshotHash)))) throw new BadRequestException('Exact quotation revision required');
  return v as EmailDraftInput;
}
function object(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
const fingerprint = (value: unknown) => createHash('sha256').update(stableStringify(value)).digest('hex');

export async function loadEmailDraftContext(db: Prisma.TransactionClient, actor: AuthUser, input: EmailDraftInput) {
  if (!actor.tenantId || !actor.permissions.includes(DRAFT_ENTITY_PERMISSIONS[input.entityType] as PermissionCode)) throw new ForbiddenException('Entity read permission required');
  const where = { id: input.entityId, tenantId: actor.tenantId };
  let raw: unknown; let facts: Record<string, unknown>; let ref: string;
  if (input.entityType === 'rfq') {
    const row = await db.salesRfq.findFirst({ where, select: { rfqNo: true, status: true, targetResponseAt: true, updatedAt: true, lines: { orderBy: { lineNo: 'asc' }, take: 13, select: { requestedText: true, quantity: true, uomCode: true, requestedDueDate: true } } } });
    if (!row) throw new NotFoundException('RFQ not found'); raw = row; ref = row.rfqNo;
    facts = { number: ref, status: row.status, targetResponseAt: row.targetResponseAt, lines: row.lines.map(l => ({ description: l.requestedText, quantity: l.quantity?.toString() ?? null, unit: l.uomCode, requestedDueDate: l.requestedDueDate })) };
  } else if (input.entityType === 'supplier_inquiry') {
    const row = await db.procSupplierInquiry.findFirst({ where, select: { inquiryNo: true, status: true, supplierCompanyName: true, updatedAt: true, lines: { orderBy: { lineNo: 'asc' }, take: 13, select: { requestedText: true, quantity: true, uom: true, requestedDueDate: true } } } });
    if (!row) throw new NotFoundException('Supplier inquiry not found'); raw = row; ref = row.inquiryNo;
    facts = { number: ref, status: row.status, supplier: row.supplierCompanyName, lines: row.lines.map(l => ({ description: l.requestedText, quantity: l.quantity.toString(), unit: l.uom, requestedDueDate: l.requestedDueDate })) };
  } else if (input.entityType === 'claim') {
    const row = await db.claim.findFirst({ where, select: { claimNo: true, status: true, claimType: true, causeType: true, updatedAt: true, items: { orderBy: { lineNo: 'asc' }, take: 13, select: { productName: true, quantity: true, uomCode: true } } } });
    if (!row) throw new NotFoundException('Claim not found'); raw = row; ref = row.claimNo;
    facts = { number: ref, status: row.status, type: row.claimType, cause: row.causeType, lines: row.items.map(l => ({ description: l.productName, quantity: l.quantity.toString(), unit: l.uomCode })) };
  } else if (input.entityType === 'sales_order') {
    const row = await db.salesOrder.findFirst({ where, select: { orderNo: true, status: true, ...salesOrderPromiseFields, paymentTerms: true, incoterm: true, linesJson: true, participantsJson: true, updatedAt: true } });
    if (!row) throw new NotFoundException('Sales order not found'); raw = row; ref = row.orderNo;
    const roles = object(row.participantsJson);
    facts = { number: ref, status: row.status, promisedDate: effectivePromisedDate(row), paymentTerms: row.paymentTerms, incoterm: row.incoterm, buyer: object(roles.buyerPayer).name, shipTo: object(roles.shipTo).name, lines: array(row.linesJson).map(l => { const line = object(l); return { description: line.productName ?? line.requestedText, quantity: line.quantity, unit: line.uom }; }) };
  } else {
    const row = await db.salesQuotation.findFirst({ where, select: { quotationNo: true, revisionsJson: true, currentRevisionNo: true, requesterCompanyId: true, updatedAt: true } });
    if (!row) throw new NotFoundException('Quotation not found'); raw = row; ref = row.quotationNo;
    const revision = array(row.revisionsJson).map(object).find(r => r.revisionId === input.revisionId && r.revisionNo === input.revisionNo);
    if (!revision || row.currentRevisionNo !== input.revisionNo || fingerprint(Object.fromEntries(Object.entries(revision).filter(([k]) => k !== 'status' && k !== 'sentAt'))) !== input.revisionSnapshotHash) throw new ConflictException('Quotation revision changed');
    const recipient = object(object(revision.participants).quoteRecipient);
    const companyId = revision.participants == null ? row.requesterCompanyId : typeof recipient.companyId === 'string' ? recipient.companyId : null;
    if (!companyId || !await db.crmContact.findFirst({ where: { companyId, company: { tenantId: actor.tenantId }, email: { equals: input.recipient, mode: 'insensitive' } }, select: { id: true } })) throw new ForbiddenException('Recipient is not a contact of this quotation recipient');
    facts = { number: ref, revisionNo: revision.revisionNo, status: revision.status, recipientCompany: recipient.name, currency: revision.currencyCode, validUntil: revision.validUntil, paymentTerms: revision.paymentTerms, incoterm: revision.incoterm, lines: array(revision.lines).map(l => { const line = object(l); return { description: line.requestedText, quantity: line.quantity, unit: line.uom }; }) };
  }
  let truncated = false;
  function bounded(value: unknown): unknown {
    if (typeof value === 'string') { if (value.length > 240) { truncated = true; return value.slice(0, 240); } return value; }
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) { if (value.length > 12) truncated = true; return value.slice(0, 12).map(bounded); }
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,bounded(v)]));
    return value;
  }
  const safe = bounded(facts);
  return { ref, fingerprint: fingerprint(raw), contextTruncated: truncated, text: JSON.stringify({ facts: safe, ...(input.selectedText ? { operatorSelectedText: input.selectedText } : {}), contextTruncated: truncated }) };
}
