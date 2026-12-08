import { assertSalesOrderCustomerResolved, assertOperationalSalesOrder } from '../../sales-orders/sales-order-history';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../auth/auth.types';
import { FinanceLedgerService } from '../../balances/finance-ledger.service';
import { stableStringify } from '../../common/idempotency.service';
import { parseFinancialAmount } from '../../common/money-input';
import { PrismaService } from '../../database/prisma.service';
import { ICountClient } from '../icount/icount.client';
import { mapICountDocToFiscal } from '../icount/icount.mapper';
import { ICountDocType } from '../icount/icount.types';
import { IntegrationConfigService } from '../config/integration-config.service';
import type { CreateTaxDocumentRequest, CreateTaxDocumentResult, TaxEventReason } from './billing.types';
import type { ICountCreateDocRequest, ICountDocTypeValue } from '../icount/icount.types';

const FISCAL_DOCUMENT_LEASE_MS = 5 * 60 * 1000;

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly icountClient: ICountClient,
    private readonly configService: IntegrationConfigService,
    @Optional()
    private readonly financeLedger?: FinanceLedgerService,
  ) {}

  /**
   * Create a tax document in iCount and store it locally.
   * Idempotent: if a document for this order+reason already exists, returns the existing one.
   */
  async createTaxDocument(
    tenantId: string,
    req: CreateTaxDocumentRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<CreateTaxDocumentResult> {
    const docType = this.resolveDocType(req.reason);
    const docTypeName = this.reasonToDocTypeName(req.reason);
    this.assertActor(tenantId, actor);
    const key = this.requiredOperationKey(idempotencyKey);

    // Load order
    const order = await this.prisma.salesOrder.findUnique({ where: { id: req.orderId } });
    if (!order || order.tenantId !== tenantId) {
      throw new NotFoundException(`SalesOrder ${req.orderId} not found`);
    }

    assertOperationalSalesOrder(order);
    assertSalesOrderCustomerResolved(order);

    const orderTotal = parseFinancialAmount(order.totalAmount);

    // Authenticate with iCount
    const creds = await this.configService.getCredentials(tenantId, 'icount');
    const session = await this.icountClient.authenticate(creds);

    // Find iCount client_id for this company
    const icountClientId = order.companyId
      ? await this.resolveICountClientId(tenantId, order.companyId)
      : undefined;

    // Build line items from order linesJson
    const lines = this.buildDocLines(order.linesJson as unknown as OrderLine[]);

    if (lines.length === 0) {
      throw new BadRequestException('Order has no lines to invoice');
    }

    const payload: ICountCreateDocRequest = {
      doc_type: docType,
      ...(icountClientId ? { client_id: icountClientId } : { client_name: order.customerCompanyName }),
      currency: order.currencyCode,
      lang: 'he',
      notes: req.notes ?? `Order ${order.orderNo}`,
      items: lines,
      payment_type: req.reason === 'paid' || req.reason === 'shipped_paid' ? 3 : 0,
    };

    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(
      stableStringify({
        tenantId,
        orderId: order.id,
        reason: req.reason,
        notes: req.notes?.trim() || null,
        payload,
      }),
    );
    const reservation = await this.reserveCreation({
      tenantId,
      salesOrderId: order.id,
      docType: docTypeName,
      reason: req.reason,
      actorUserId: actor.id,
      operationKeyHash,
      requestHash,
    });
    if (reservation.blockedUnknownOutcome) {
      throw new ConflictException({
        code: 'FISCAL_DOCUMENT_CREATION_ACTIVE_OR_UNKNOWN',
        message: 'Verify the provider outcome before another creation attempt',
      });
    }
    if (reservation.fiscalDocumentId) {
      const existing = await this.prisma.fiscalDocument.findFirst({
        where: { id: reservation.fiscalDocumentId, tenantId },
      });
      if (!existing) {
        throw new ConflictException(
          'Fiscal-document operation points to a missing document',
        );
      }
      await this.recordFinance(existing.id, actor);
      return this.toResult(existing);
    }

    this.logger.log(`Creating iCount doc type=${docType} for order ${order.orderNo}`);
    let createRes;
    try {
      createRes = await this.icountClient.createDocument(session, payload);
    } catch (error) {
      await this.markOperationFailure(
        reservation.operationId,
        tenantId,
        'outcome_unknown',
        'PROVIDER_OUTCOME_UNKNOWN',
        this.safeFailure(error),
      );
      throw new ServiceUnavailableException({
        code: 'FISCAL_DOCUMENT_OUTCOME_UNKNOWN',
        message:
          'The provider outcome is unknown. Verify iCount before attempting another document.',
      });
    }

    if (!createRes.status || !createRes.doc_id) {
      await this.markOperationFailure(
        reservation.operationId,
        tenantId,
        'failed_rejected',
        'PROVIDER_REJECTED',
        createRes.reason ?? 'unknown',
      );
      throw new BadRequestException(`iCount doc creation failed: ${createRes.reason ?? 'unknown'}`);
    }

    await this.prisma.fiscalDocumentOperation.updateMany({
      where: { id: reservation.operationId, tenantId },
      data: {
        status: 'provider_accepted',
        providerExternalId: createRes.doc_id,
        leaseUntil: null,
      },
    });

    // Fetch full doc from iCount
    let fullDoc: unknown = null;
    try {
      const docRes = await this.icountClient.getDocument(session, createRes.doc_id);
      const docsArr = Array.isArray(docRes.docs)
        ? docRes.docs
        : Object.values(docRes.docs ?? {});
      fullDoc = docsArr[0] ?? null;
    } catch (error) {
      this.logger.warn(
        `iCount document ${createRes.doc_id} was created but detail fetch failed: ${this.safeFailure(error)}`,
      );
    }

    const fiscalData = mapICountDocToFiscal(
      (fullDoc as Parameters<typeof mapICountDocToFiscal>[0] | null) ?? {
        doc_id: createRes.doc_id,
        doc_no: createRes.doc_no ?? '',
        doc_type: docType,
        client_name: order.customerCompanyName,
        date: new Date().toISOString().slice(0, 10),
        total_price: orderTotal,
        doc_url: createRes.doc_url,
      },
      tenantId,
      {
        entityType: 'sales_order',
        entityId: order.id,
        entityNo: order.orderNo,
        companyId: order.companyId ?? undefined,
      },
    );

    let saved;
    try {
      saved = await this.finalizeCreation(
        reservation.operationId,
        tenantId,
        order.id,
        docTypeName,
        createRes.doc_id,
        fiscalData,
      );
    } catch (error) {
      await this.markOperationFailure(
        reservation.operationId,
        tenantId,
        'outcome_unknown',
        'POST_PROVIDER_FINALIZATION_FAILED',
        this.safeFailure(error),
        createRes.doc_id,
      );
      throw new ServiceUnavailableException({
        code: 'FISCAL_DOCUMENT_OUTCOME_UNKNOWN',
        message:
          'The provider created the document, but local finalization is uncertain. Retry will not create another document.',
      });
    }

    await this.recordFinance(saved.id, actor);

    this.logger.log(`Fiscal doc ${saved.docNo} saved (id=${saved.id})`);
    return this.toResult(saved);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async reserveCreation(input: {
    tenantId: string;
    salesOrderId: string;
    docType: string;
    reason: TaxEventReason;
    actorUserId: string;
    operationKeyHash: string;
    requestHash: string;
  }): Promise<{
    operationId: string;
    fiscalDocumentId: string | null;
    blockedUnknownOutcome?: boolean;
  }> {
    return this.serializable(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`fiscal-document:${input.tenantId}:${input.salesOrderId}:${input.docType}`}, 0))`,
      );
      const document = await tx.fiscalDocument.findFirst({
        where: {
          tenantId: input.tenantId,
          entityType: 'sales_order',
          entityId: input.salesOrderId,
          docType: input.docType,
          status: 'issued',
        },
        select: { id: true },
      });
      if (document) {
        return { operationId: '', fiscalDocumentId: document.id };
      }

      const operation = await tx.fiscalDocumentOperation.findUnique({
        where: {
          tenantId_salesOrderId_docType: {
            tenantId: input.tenantId,
            salesOrderId: input.salesOrderId,
            docType: input.docType,
          },
        },
      });
      if (operation?.status === 'completed' && operation.fiscalDocumentId) {
        return {
          operationId: operation.id,
          fiscalDocumentId: operation.fiscalDocumentId,
        };
      }
      if (
        operation?.status === 'sending' &&
        (!operation.leaseUntil || operation.leaseUntil.getTime() <= Date.now())
      ) {
        await tx.fiscalDocumentOperation.update({
          where: { id: operation.id },
          data: {
            status: 'outcome_unknown',
            leaseUntil: null,
            failureCode: 'LEASE_EXPIRED_WITH_UNKNOWN_PROVIDER_OUTCOME',
            failureDetail:
              'The fiscal-document creation lease expired before a durable provider outcome was recorded.',
          },
        });
        return {
          operationId: operation.id,
          fiscalDocumentId: null,
          blockedUnknownOutcome: true,
        };
      }
      if (
        operation &&
        ['sending', 'provider_accepted', 'outcome_unknown'].includes(
          operation.status,
        )
      ) {
        throw new ConflictException({
          code: 'FISCAL_DOCUMENT_CREATION_ACTIVE_OR_UNKNOWN',
          message:
            operation.status === 'outcome_unknown'
              ? 'Verify the provider outcome before another creation attempt'
              : 'Fiscal-document creation is already in progress',
        });
      }
      if (operation) {
        const updated = await tx.fiscalDocumentOperation.update({
          where: { id: operation.id },
          data: {
            reason: input.reason,
            actorUserId: input.actorUserId,
            operationKeyHash: input.operationKeyHash,
            requestHash: input.requestHash,
            status: 'sending',
            leaseUntil: new Date(Date.now() + FISCAL_DOCUMENT_LEASE_MS),
            providerExternalId: null,
            failureCode: null,
            failureDetail: null,
          },
        });
        return { operationId: updated.id, fiscalDocumentId: null };
      }

      const reusedKey = await tx.fiscalDocumentOperation.findFirst({
        where: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          operationKeyHash: input.operationKeyHash,
        },
        select: { id: true },
      });
      if (reusedKey) {
        throw new ConflictException(
          'Idempotency key was already used for another fiscal document',
        );
      }
      const created = await tx.fiscalDocumentOperation.create({
        data: {
          id: randomUUID(),
          ...input,
          status: 'sending',
          leaseUntil: new Date(Date.now() + FISCAL_DOCUMENT_LEASE_MS),
        },
      });
      return { operationId: created.id, fiscalDocumentId: null };
    });
  }

  private async finalizeCreation(
    operationId: string,
    tenantId: string,
    salesOrderId: string,
    docType: string,
    providerExternalId: string,
    fiscalData: Prisma.FiscalDocumentUncheckedCreateInput,
  ) {
    return this.serializable(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`fiscal-document:${tenantId}:${salesOrderId}:${docType}`}, 0))`,
      );
      let document = await tx.fiscalDocument.findFirst({
        where: {
          OR: [
            // doc_id is unique only inside one iCount company (#38).
            { tenantId, provider: 'icount', externalId: providerExternalId },
            {
              tenantId,
              entityType: 'sales_order',
              entityId: salesOrderId,
              docType,
              status: 'issued',
            },
          ],
        },
      });
      if (
        document &&
        (document.tenantId !== tenantId || document.entityId !== salesOrderId)
      ) {
        throw new ConflictException(
          'Provider document is already linked to another order',
        );
      }
      document ??= await tx.fiscalDocument.create({ data: fiscalData });
      await tx.fiscalDocumentOperation.update({
        where: { id: operationId },
        data: {
          status: 'completed',
          leaseUntil: null,
          providerExternalId,
          fiscalDocumentId: document.id,
          failureCode: null,
          failureDetail: null,
        },
      });
      return document;
    });
  }

  private async markOperationFailure(
    operationId: string,
    tenantId: string,
    status: 'failed_rejected' | 'outcome_unknown',
    failureCode: string,
    failureDetail: string,
    providerExternalId?: string,
  ): Promise<void> {
    await this.prisma.fiscalDocumentOperation.updateMany({
      where: { id: operationId, tenantId, status: { not: 'completed' } },
      data: {
        status,
        leaseUntil: null,
        failureCode,
        failureDetail: failureDetail.slice(0, 2_000),
        ...(providerExternalId ? { providerExternalId } : {}),
      },
    });
  }

  private async recordFinance(
    fiscalDocumentId: string,
    actor: AuthUser,
  ): Promise<void> {
    if (this.financeLedger) {
      await this.financeLedger.recordFiscalDocument(fiscalDocumentId, actor);
    }
  }

  private assertActor(tenantId: string, actor: AuthUser): void {
    if (actor.tenantId !== tenantId) {
      throw new ConflictException('Actor tenant does not match target tenant');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actor.id)) {
      throw new BadRequestException('actor.id must be a UUID');
    }
  }

  private requiredOperationKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length < 8 || key.length > 200) {
      throw new BadRequestException(
        'Idempotency-Key header must contain 8-200 characters',
      );
    }
    return key;
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private safeFailure(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private async serializable<T>(
    handler: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.prisma.$transaction(handler, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        lastError = error;
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || error.code === 'P2002');
        if (!retryable || attempt === 3) throw error;
      }
    }
    throw lastError;
  }

  private resolveDocType(reason: TaxEventReason): ICountDocTypeValue {
    switch (reason) {
      case 'shipped':
        return ICountDocType.TAX_INVOICE;
      case 'paid':
        return ICountDocType.RECEIPT;
      case 'shipped_paid':
        return ICountDocType.TAX_INVOICE_RECEIPT;
      case 'proforma':
        return ICountDocType.PROFORMA;
    }
  }

  private reasonToDocTypeName(reason: TaxEventReason): string {
    switch (reason) {
      case 'shipped':     return 'tax_invoice';
      case 'paid':        return 'receipt';
      case 'shipped_paid': return 'tax_invoice_receipt';
      case 'proforma':    return 'proforma';
    }
  }

  private async resolveICountClientId(
    tenantId: string,
    companyId: string,
  ): Promise<string | undefined> {
    const company = await this.prisma.crmCompany.findFirst({
      where: { id: companyId, tenantId, externalSource: 'icount' },
    });

    if (!company?.externalId) return undefined;
    // externalId for clients is the raw client_id (no prefix)
    return company.externalId;
  }

  private buildDocLines(lines: OrderLine[]): Array<{ description: string; quantity: number; price: number }> {
    if (!Array.isArray(lines)) return [];
    return lines
      .filter((l) => l && l.requestedText)
      .map((l) => ({
        description: l.productName ?? l.requestedText,
        quantity: parseFloat(String(l.quantity)) || 1,
        price: parseFloat(String(l.unitPrice)) || 0,
      }));
  }

  private toResult(doc: {
    id: string;
    docNo: string;
    docType: string;
    externalId: string;
    pdfUrl: string | null;
    totalAmount: unknown;
    currencyCode: string;
  }): CreateTaxDocumentResult {
    return {
      fiscalDocumentId: doc.id,
      docNo: doc.docNo,
      docType: doc.docType,
      externalId: doc.externalId,
      pdfUrl: doc.pdfUrl,
      totalAmount: parseFloat(String(doc.totalAmount)) || 0,
      currencyCode: doc.currencyCode,
    };
  }
}

interface OrderLine {
  requestedText: string;
  productName?: string | null;
  quantity: number | string;
  unitPrice?: string | number;
}
