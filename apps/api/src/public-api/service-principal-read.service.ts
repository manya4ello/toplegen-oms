import { ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { icountFinancialState } from '../integrations/icount/icount-document';
import { projectICountClientStatement, type ICountExternalStatementProjection } from '../integrations/icount/icount-client-ledger';
import { SettingsService } from '../settings/settings.service';
import { isCustomerOrderInvoiceArtifact, verifiedPdfBytes } from './customer-order-invoice-artifact';

const SHIPPING_TYPES = ['invoice', 'packing_list', 'consignment_note', 'cmr', 'air_waybill', 'bill_of_lading'];
const unavailable = () => new NotFoundException('Customer document is unavailable');
const INVOICE_CLASSIFICATION_SELECT = {
  id: true, entityType: true, entityId: true, documentType: true, language: true, version: true, title: true,
  createdAt: true, createdByLogin: true, documentLanguageSource: true, sourceRevisionId: true, sourceRevisionNo: true,
  renderSnapshotJson: true, legalSnapshotJson: true, artifactSha256: true, artifactSize: true,
} as const;

/** Explicit customer-facing projections; no broad financial or attachment access. */
@Injectable()
export class ServicePrincipalReadService {
  constructor(private readonly db: PrismaService, private readonly context: TenantContextService, private readonly settings: SettingsService) {}

  private tenant(actor: AuthUser) {
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Durable customer data is unavailable');
    const tenantId = this.context.getTenantId();
    if (actor.tenantId !== tenantId) throw unavailable();
    if (actor.portalCompanyId || actor.portalRole) throw new ForbiddenException('Employee access required');
    return tenantId;
  }

  private async customer(companyId: string, actor: AuthUser) {
    const tenantId = this.tenant(actor);
    const customer = await this.db.crmCompany.findFirst({
      where: { id: companyId, tenantId, ...companyVisibilityWhere(actor), roles: { some: { roleType: 'customer' } } },
      select: { id: true, displayName: true },
    });
    if (!customer) throw unavailable();
    return { tenantId, customer };
  }

  async customerDocuments(companyId: string, actor: AuthUser, limit: number, offset: number) {
    const { tenantId } = await this.customer(companyId, actor);
    const where: Prisma.FiscalDocumentWhereInput = {
      tenantId, companyId, provider: 'icount',
      OR: [{ entityType: null, entityId: null }, { entityType: 'sales_order' }],
      docType: { in: ['proforma', 'invoice', 'tax_invoice', 'tax_invoice_receipt', 'receipt', 'credit_note'] },
    };
    const [rows, total] = await Promise.all([
      this.db.fiscalDocument.findMany({ where, orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }], take: limit, skip: offset,
        select: { id: true, docType: true, docNo: true, status: true, currencyCode: true, totalAmount: true,
          vatAmount: true, issuedAt: true, updatedAt: true, rawJson: true } }),
      this.db.fiscalDocument.count({ where }),
    ]);
    const items = rows.map(({ rawJson, ...row }) => ({ ...row, totalAmount: row.totalAmount.toString(),
      vatAmount: row.vatAmount?.toString() ?? null, issuedAt: row.issuedAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      ...icountFinancialState(rawJson) }));
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  async customerBalances(companyId: string, actor: AuthUser, limit: number, offset: number) {
    if (actor.principalType !== 'service' && !actor.permissions.includes('balances.read')) {
      throw new ForbiddenException('Customer finance read permission required');
    }
    const { tenantId, customer } = await this.customer(companyId, actor);
    const where: Prisma.FinBalanceEntryWhereInput = {
      tenantId, companyId, kind: { in: ['receivable', 'advance_received'] }, sourcePurchaseOrderId: null,
    };
    const [rows, total, totals, externalStatement] = await Promise.all([
      this.db.finBalanceEntry.findMany({ where, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }], take: limit, skip: offset,
        select: { id: true, kind: true, referenceType: true, referenceNo: true, currencyCode: true,
          dueDate: true, status: true, originalAmount: true, openAmount: true, settledAmount: true,
          events: { where: { tenantId }, orderBy: { occurredAt: 'desc' },
            select: { id: true, eventType: true, signedAmount: true, currencyCode: true, occurredAt: true } } } }),
      this.db.finBalanceEntry.count({ where }),
      this.db.finBalanceEntry.groupBy({ by: ['kind', 'currencyCode'], where,
        _sum: { originalAmount: true, openAmount: true, settledAmount: true } }),
      this.customerExternalStatement(companyId, actor),
    ]);
    return { company: customer, source: 'toplegen_balance_ledger',
      totals: totals.map((row) => ({ kind: row.kind, currencyCode: row.currencyCode,
        originalAmount: row._sum.originalAmount?.toString() ?? '0.00',
        openAmount: row._sum.openAmount?.toString() ?? '0.00', settledAmount: row._sum.settledAmount?.toString() ?? '0.00' })),
      items: rows.map((row) => ({ ...row, originalAmount: row.originalAmount.toString(),
        openAmount: row.openAmount.toString(), settledAmount: row.settledAmount.toString(),
        events: row.events.map((event) => ({ ...event, signedAmount: event.signedAmount.toString(), occurredAt: event.occurredAt.toISOString() })) })),
      total, limit, offset, hasMore: offset + rows.length < total, externalStatement };
  }

  private async customerExternalStatement(companyId: string, actor: AuthUser): Promise<ICountExternalStatementProjection | null> {
    const tenantId = this.tenant(actor);
    // One read snapshot binds the current customer identity to the latest attempt,
    // including failed/running attempts. Never fall back to an older success.
    return this.db.$transaction(async (tx) => {
      const company = await tx.crmCompany.findFirst({
        where: { id: companyId, tenantId, ...companyVisibilityWhere(actor),
          externalSource: 'icount', roles: { some: { roleType: 'customer' } } },
        select: { id: true, externalId: true },
      });
      if (!company?.externalId || !/^[1-9]\d{0,18}$/.test(company.externalId)) return null;
      // Count all customer bindings, including ones this actor cannot list.
      // Visibility must not turn an ambiguous provider identity into a unique one.
      const bindings = await tx.crmCompany.findMany({
        where: { tenantId, externalSource: 'icount', externalId: company.externalId,
          roles: { some: { roleType: 'customer' } } },
        select: { id: true }, take: 2,
      });
      const [binding] = bindings;
      if (bindings.length !== 1 || !binding || binding.id !== companyId) return null;
      const latest = await tx.externalSyncLog.findFirst({
        where: { tenantId, provider: 'icount', entityType: 'documents' },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        select: { reportJson: true, status: true, startedAt: true, finishedAt: true },
      });
      if (!latest) return null;
      const status = ['running', 'done', 'failed'].includes(latest.status) ? latest.status : 'unknown';
      return projectICountClientStatement(latest.reportJson, companyId, company.externalId,
        { status, startedAt: latest.startedAt, finishedAt: latest.finishedAt });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async outboundShipment(shipmentId: string, actor: AuthUser) {
    if (actor.principalType !== 'service' && !actor.permissions.includes('dashboard.read')) {
      throw new ForbiddenException('Native document read permission required');
    }
    const tenantId = this.tenant(actor);
    const shipment = await this.db.logShipment.findFirst({ where: { id: shipmentId, tenantId, direction: 'outgoing', origin: 'sourced' },
      select: { id: true, sourceSalesOrderId: true } });
    if (!shipment?.sourceSalesOrderId) throw unavailable();
    const order = await this.db.salesOrder.findFirst({ where: { id: shipment.sourceSalesOrderId, tenantId,
      origin: { in: ['direct', 'quotation', 'trial'] }, status: { notIn: ['draft', 'cancelled', 'historical_executed'] } },
      select: { id: true, companyId: true, orderNo: true, customerCompanyName: true, currencyCode: true, totalAmount: true,
        paymentTerms: true, incoterm: true, linesJson: true, participantsJson: true } });
    if (!order?.companyId) throw unavailable();
    const { customer } = await this.customer(order.companyId, actor);
    return { tenantId, shipmentId, order, customer };
  }

  private async invoiceSeller() {
    const profile = await this.settings.getCompanySettings();
    return { name: profile.name, address: profile.address ?? process.env.OUR_COMPANY_ADDRESS ?? '',
      phone: profile.phone ?? process.env.OUR_COMPANY_PHONE ?? '', email: profile.email ?? process.env.OUR_COMPANY_EMAIL ?? '',
      taxId: profile.taxId ?? '' };
  }

  async shipmentDocuments(shipmentId: string, actor: AuthUser) {
    const { tenantId, order, customer } = await this.outboundShipment(shipmentId, actor);
    const rows = await this.db.docGeneratedDocument.findMany({
      where: { tenantId, entityType: 'shipment', entityId: shipmentId, documentType: { in: SHIPPING_TYPES },
        artifactSha256: { not: null }, artifactSize: { gt: 0 }, renderSnapshotJson: { not: Prisma.DbNull } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 200,
      select: { id: true, documentType: true, language: true, version: true, createdAt: true },
    });
    const candidates = await this.db.docGeneratedDocument.findMany({
      where: { tenantId, entityType: 'sales_order', entityId: order.id, documentType: 'invoice',
        artifactSha256: { not: null }, artifactSize: { gt: 0 }, renderSnapshotJson: { not: Prisma.DbNull } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 200, select: INVOICE_CLASSIFICATION_SELECT,
    });
    const seller = candidates.length ? await this.invoiceSeller() : null;
    const related = seller ? candidates.filter((row) => isCustomerOrderInvoiceArtifact(row, { order, customer, seller })) : [];
    return { items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(),
      downloadPath: `/api/v1/shipments/${shipmentId}/documents/${row.id}/pdf` })),
      relatedOrderDocuments: { scope: 'sales_order', sourceSalesOrderId: order.id, shipmentCoverage: 'unknown',
        items: related.map((row) => ({ id: row.id, documentType: row.documentType, language: row.language, version: row.version,
          createdAt: row.createdAt.toISOString(), downloadPath: `/api/v1/shipments/${shipmentId}/documents/${row.id}/pdf` })) } };
  }

  async shipmentDocumentPdf(shipmentId: string, documentId: string, actor: AuthUser) {
    const { tenantId, order, customer } = await this.outboundShipment(shipmentId, actor);
    // Native generated PDFs use the typed render snapshot, never the customizable HTML template.
    // Arbitrary uploaded attachments and inbound/supplier documents cannot enter this path.
    const row = await this.db.docGeneratedDocument.findFirst({
      where: { id: documentId, tenantId, OR: [
        { entityType: 'shipment', entityId: shipmentId, documentType: { in: SHIPPING_TYPES } },
        { entityType: 'sales_order', entityId: order.id, documentType: 'invoice' },
      ] },
      select: { ...INVOICE_CLASSIFICATION_SELECT, pdfContent: true },
    });
    const snapshot = row?.renderSnapshotJson;
    if (!row?.pdfContent || !row.artifactSha256 || !row.artifactSize || !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw unavailable();
    if (row.entityType === 'sales_order' && !isCustomerOrderInvoiceArtifact(row, { order, customer, seller: await this.invoiceSeller() })) throw unavailable();
    const content = verifiedPdfBytes(row);
    if (!content) throw unavailable();
    return { content, fileName: `shipment-${shipmentId}-${documentId}.pdf` };
  }
}
