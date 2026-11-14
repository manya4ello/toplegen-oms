import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { ICountClient, ICountDocument, ICountItem, ICountSupplier } from './icount.types';
import { ICountDocType } from './icount.types';
import { providerMoney } from './icount-document';

const ICOUNT_SOURCE = 'icount';
type Json = Prisma.InputJsonValue;

// ── Company (client) ──────────────────────────────────────────────────────────

export function mapICountClientToCompany(c: ICountClient, tenantId: string) {
  return {
    id: randomUUID(),
    tenantId,
    legalName: c.company_name?.trim() || c.client_name,
    displayName: c.business_name ?? c.company_name?.trim() ?? c.client_name,
    taxId: c.vat_id ?? c.vat_number ?? null,
    email: c.email ?? c.client_email ?? null,
    managerName: c.contact_person ?? null,
    city: c.city ?? null,
    countryCode: c.country ?? null,
    notes: c.notes ?? null,
    isActive: toActive(c.active),
    externalId: c.client_id,
    externalSource: ICOUNT_SOURCE,
    externalSyncedAt: new Date(),
    locallyModified: false,
  };
}

export function mergeICountClientIntoCompany(
  existing: Record<string, unknown>,
  c: ICountClient,
) {
  return {
    legalName: c.company_name?.trim() || c.client_name,
    displayName: c.business_name ?? c.company_name?.trim() ?? c.client_name,
    taxId: c.vat_id ?? c.vat_number ?? null,
    email: c.email ?? c.client_email ?? null,
    managerName: c.contact_person ?? null,
    city: c.city ?? null,
    countryCode: c.country ?? null,
    isActive: toActive(c.active),
    externalSyncedAt: new Date(),
    locallyModified: false,
    // preserve OMS-owned fields
    notes: existing.notes as string | null,
    bankAccountsJson: (existing.bankAccountsJson ?? Prisma.JsonNull) as Json,
    addressesJson: (existing.addressesJson ?? Prisma.JsonNull) as Json,
    salesContextJson: (existing.salesContextJson ?? Prisma.JsonNull) as Json,
    procurementContextJson: (existing.procurementContextJson ?? Prisma.JsonNull) as Json,
    balancesJson: (existing.balancesJson ?? Prisma.JsonNull) as Json,
  };
}

// ── Company (supplier) ────────────────────────────────────────────────────────

export function mapICountSupplierToCompany(s: ICountSupplier, tenantId: string) {
  return {
    id: randomUUID(),
    tenantId,
    legalName: s.supplier_name,
    displayName: s.supplier_name,
    taxId: s.vat_number ?? null,
    managerName: s.contact_person ?? null,
    city: s.city ?? null,
    countryCode: s.country ?? null,
    notes: s.notes ?? null,
    isActive: toActive(s.active),
    externalId: s.supplier_id,
    externalSource: ICOUNT_SOURCE,
    externalSyncedAt: new Date(),
    locallyModified: false,
  };
}

// ── Product ───────────────────────────────────────────────────────────────────

export function mapICountItemToProduct(item: ICountItem, tenantId: string) {
  return {
    id: randomUUID(),
    tenantId,
    internalCode: item.sku ?? null,
    defaultName: item.item_name,
    description: item.description ?? null,
    baseUomCode: item.unit ?? 'pcs',
    categoryName: item.category ?? null,
    isActive: toActive(item.active),
    externalId: item.item_id,
    externalSource: ICOUNT_SOURCE,
    externalSyncedAt: new Date(),
    locallyModified: false,
  };
}

export function mergeICountItemIntoProduct(
  existing: Record<string, unknown>,
  item: ICountItem,
) {
  return {
    defaultName: item.item_name,
    description: item.description ?? null,
    baseUomCode: (item.unit ?? existing.baseUomCode ?? 'pcs') as string,
    categoryName: item.category ?? null,
    isActive: toActive(item.active),
    externalSyncedAt: new Date(),
    locallyModified: false,
    // preserve OMS-owned fields
    brandName: existing.brandName as string | null,
    manufacturerName: existing.manufacturerName as string | null,
    packagingJson: (existing.packagingJson ?? Prisma.JsonNull) as Json,
    availabilityJson: (existing.availabilityJson ?? Prisma.JsonNull) as Json,
    procurementContextJson: (existing.procurementContextJson ?? Prisma.JsonNull) as Json,
    internalCode: (existing.internalCode ?? item.sku ?? null) as string | null,
  };
}

// ── Fiscal document ───────────────────────────────────────────────────────────

const DOC_TYPE_MAP: Record<number, string> = {
  [ICountDocType.TAX_INVOICE]: 'tax_invoice',
  [ICountDocType.TAX_INVOICE_RECEIPT]: 'tax_invoice_receipt',
  [ICountDocType.RECEIPT]: 'receipt',
  [ICountDocType.CREDIT_NOTE]: 'credit_note',
  [ICountDocType.INVOICE]: 'invoice',
  [ICountDocType.PROFORMA]: 'proforma',
};

export function mapICountDocToFiscal(
  doc: ICountDocument,
  tenantId: string,
  opts?: { entityType?: string; entityId?: string; entityNo?: string; companyId?: string },
) {
  const total = providerMoney(doc.total_price);
  const vat = doc.vat_sum == null ? null : providerMoney(doc.vat_sum);
  if (!total || (doc.vat_sum != null && !vat)) throw new Error('ICOUNT_UNKNOWN_DOCUMENT_TOTAL');
  return {
    id: randomUUID(),
    tenantId,
    provider: ICOUNT_SOURCE,
    externalId: doc.doc_id,
    docType: DOC_TYPE_MAP[doc.doc_type] ?? doc.sourceDocType ?? `type_${doc.doc_type}`,
    docNo: doc.doc_no,
    entityType: opts?.entityType ?? null,
    entityId: opts?.entityId ?? null,
    entityNo: opts?.entityNo ?? null,
    companyId: opts?.companyId ?? null,
    companyName: doc.client_name ?? null,
    currencyCode: doc.currency ?? 'ILS',
    totalAmount: total,
    vatAmount: vat,
    issuedAt: doc.date ? new Date(doc.date) : new Date(),
    status: doc.sourceStatus ?? 'issued',
    pdfUrl: doc.doc_url ?? null,
    rawJson: doc as unknown as Json,
  };
}

// ── Util ──────────────────────────────────────────────────────────────────────

function toActive(val: boolean | string | undefined): boolean {
  return val !== false && val !== 'false' && val !== '0';
}
