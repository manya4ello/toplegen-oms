import { createHash } from 'node:crypto';
import { PARTICIPANT_ROLES, type TransactionParticipants } from '../common/transaction-participants';
import { participantDocumentDetails } from '../document-generation/participant-document-details';

type JsonObject = Record<string, unknown>;
export interface CustomerInvoiceContext {
  order: { id: string; orderNo: string; customerCompanyName: string; currencyCode: string; totalAmount: string;
    paymentTerms: string; incoterm: string; linesJson: unknown; participantsJson: unknown };
  customer: { id: string; displayName: string };
  seller: { name: string; address: string; phone: string; email: string; taxId: string };
}
export interface CustomerInvoiceArtifact {
  entityType: string; entityId: string; documentType: string; language: string; version: number; title: string;
  createdAt: Date; createdByLogin: string; documentLanguageSource: string;
  sourceRevisionId: string | null; sourceRevisionNo: number | null;
  renderSnapshotJson: unknown; legalSnapshotJson: unknown; artifactSha256: string | null; artifactSize: number | null;
}
const object = (v: unknown): JsonObject | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as JsonObject : null;
const keys = (v: JsonObject, allowed: string[]) => Object.keys(v).every((key) => allowed.includes(key));
const sameFields = (actual: unknown, expected: JsonObject) => {
  const value = object(actual);
  return !!value && Object.keys(value).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, field]) => value[key] === field);
};
const titles = { en: 'INV', ru: 'Счёт', he: 'חשבונית' };

/** Classify existing native SO invoices; never rewrite or regenerate their bytes. */
export function isCustomerOrderInvoiceArtifact(row: CustomerInvoiceArtifact, context: CustomerInvoiceContext): boolean {
  const { order, customer, seller } = context;
  const snapshot = object(row.renderSnapshotJson), legal = object(row.legalSnapshotJson);
  if (!snapshot || !legal || row.entityType !== 'sales_order' || row.entityId !== order.id || row.documentType !== 'invoice' ||
      !Object.hasOwn(titles, row.language) || !Number.isSafeInteger(row.version) || row.version < 1 ||
      row.sourceRevisionId !== null || row.sourceRevisionNo !== null || !row.artifactSha256?.match(/^[a-f0-9]{64}$/) ||
      !Number.isSafeInteger(row.artifactSize) || Number(row.artifactSize) <= 0 ||
      order.customerCompanyName !== customer.displayName || !/^[A-Z]{3}$/.test(order.currencyCode)) return false;
  const language = row.language as keyof typeof titles;
  const generatedAt = row.createdAt.toISOString();
  if (row.title !== `${titles[language]} ${order.orderNo} (${language.toUpperCase()}) v${row.version}` ||
      !keys(snapshot, ['language', 'documentType', 'referenceNo', 'version', 'generatedAt', 'ourCompany', 'counterpartyName',
        'currencyCode', 'incoterm', 'paymentTerms', 'totalAmount', 'notes', 'details', 'lines']) ||
      snapshot.language !== language || snapshot.documentType !== 'invoice' || snapshot.referenceNo !== order.orderNo ||
      snapshot.version !== row.version || snapshot.generatedAt !== generatedAt || snapshot.counterpartyName !== customer.displayName ||
      snapshot.currencyCode !== order.currencyCode || snapshot.incoterm !== order.incoterm || snapshot.paymentTerms !== order.paymentTerms ||
      !sameFields(snapshot.ourCompany, seller) ||
      (snapshot.notes !== undefined && (typeof snapshot.notes !== 'string' || snapshot.notes.trim() !== ''))) return false;

  if (!keys(legal, ['generatedAt', 'documentLanguage', 'languageSource', 'ourCompany', 'counterparty', 'documentType', 'entityId',
    'generatedByUserId', 'generatedByLogin']) || legal.generatedAt !== generatedAt || legal.documentLanguage !== language ||
      legal.documentType !== 'invoice' || legal.entityId !== order.id || legal.generatedByLogin !== row.createdByLogin ||
      typeof legal.generatedByUserId !== 'string' || !/^[0-9a-f-]{36}$/i.test(legal.generatedByUserId) ||
      legal.languageSource !== row.documentLanguageSource || !['user_selected', 'counterparty', 'contact', 'tenant_default'].includes(row.documentLanguageSource) ||
      !sameFields(legal.counterparty, { legalName: customer.displayName }) ||
      !sameFields(legal.ourCompany, { name: seller.name, address: seller.address, email: seller.email, taxId: seller.taxId })) return false;

  const parties = object(order.participantsJson);
  let expectedDetails: Array<{ label: string; value: string }> = [];
  if (order.participantsJson != null) {
    if (!parties || !keys(parties, ['schemaVersion', 'scheme', ...PARTICIPANT_ROLES]) || parties.schemaVersion !== 1 ||
        !['direct_customer', 'dealer_sale', 'customer_quote_dealer_order'].includes(String(parties.scheme)) ||
        PARTICIPANT_ROLES.some((role) => !sameFields(parties[role], { companyId: customer.id, name: customer.displayName }))) return false;
    expectedDetails = participantDocumentDetails(parties as unknown as TransactionParticipants, language);
  }
  const details = snapshot.details ?? [];
  if (!Array.isArray(details) || details.length !== expectedDetails.length ||
      details.some((detail, index) => {
        const expected = expectedDetails[index];
        return !expected || !sameFields(detail, expected);
      })) return false;

  // Validate display strings, preserving the native formatter exactly. No totals,
  // allocations, VAT or FX are calculated by this read boundary.
  const money = (value: unknown) => typeof value === 'string' &&
    new RegExp(`^(?:${order.currencyCode} )?[+-]?\\d{1,24}(?:\\.\\d{1,12})?$`).test(value);
  if (!money(order.totalAmount) || snapshot.totalAmount !== `${order.currencyCode} ${order.totalAmount}` ||
      !Array.isArray(order.linesJson) || !order.linesJson.length || !Array.isArray(snapshot.lines) || snapshot.lines.length !== order.linesJson.length) return false;
  return order.linesJson.every((raw, index) => {
    const line = object(raw);
    if (!line || !money(line.unitPrice) || !money(line.lineTotal) || typeof line.quantity !== 'number' ||
        !Number.isFinite(line.quantity) || line.quantity <= 0 || typeof line.uom !== 'string') return false;
    const description = line.productName || line.requestedText || '';
    return typeof description === 'string' && description.length > 0 && sameFields((snapshot.lines as unknown[])[index], {
      description, quantity: String(line.quantity), uom: line.uom,
      unitPrice: `${order.currencyCode} ${line.unitPrice}`, lineTotal: `${order.currencyCode} ${line.lineTotal}`,
    });
  });
}

export function verifiedPdfBytes(row: { pdfContent: Uint8Array | null; artifactSha256: string | null; artifactSize: number | null }): Buffer | null {
  if (!row.pdfContent || !row.artifactSha256 || !row.artifactSize) return null;
  const content = Buffer.from(row.pdfContent);
  return content.length === row.artifactSize && createHash('sha256').update(content).digest('hex') === row.artifactSha256 ? content : null;
}
