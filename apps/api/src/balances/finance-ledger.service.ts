import { assertSalesOrderCustomerResolved, assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { normalizeMoneyInput } from '../common/money-input';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { lockFinanceEntry } from './finance-entry-lock';
import type {
  ConfirmBalanceMatchRequest,
  OpenBalanceDiscrepancyRequest,
  RescheduleBalanceEntryRequest,
  ResolveBalanceDiscrepancyRequest,
  SettleBalanceEntryRequest,
  UpdateBalanceEntryStatusRequest,
  UpdateBalanceFollowUpRequest,
} from './balances.types';

type Tx = Prisma.TransactionClient;

interface LedgerEntryRow {
  sourceSalesOrderId?: string | null;
  id: string;
  tenantId: string;
  companyId: string;
  companyName: string;
  referenceType: string;
  referenceNo: string;
  currencyCode: string;
  amount: string;
  originalAmount: Prisma.Decimal | null;
  openAmount: Prisma.Decimal | null;
  settledAmount: Prisma.Decimal;
  revision: number;
  dueDate: string;
  status: string;
  note: string;
  followUpOwner: string | null;
  followUpPriority: string | null;
  nextFollowUpAt: string | null;
  reconciliationState: string | null;
  resolutionOutcome: string | null;
  resolutionReason: string | null;
  resolutionDocumentId: string | null;
  resolutionDocumentNo: string | null;
}

interface LedgerOperationResponse {
  entryId: string;
  revision: number;
  eventId: string;
  discrepancyId?: string;
}

interface OperationResult {
  response: LedgerOperationResponse;
  audits: Array<Awaited<ReturnType<AuditService['recordEventDurably']>>>;
}

@Injectable()
export class FinanceLedgerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
  ) {}

  async updateStatus(
    entryId: string,
    input: UpdateBalanceEntryStatusRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    const allowed = new Set(['current', 'overdue', 'scheduled', 'settled']);
    if (!allowed.has(input.status)) {
      throw new BadRequestException('Invalid balance status');
    }
    return this.runOperation(
      'status_updated',
      entryId,
      input,
      actor,
      operationKey,
      async (tx, entry, operationId) => {
        const openAmount = this.openAmount(entry);
        if (input.status === 'settled' && !openAmount.isZero()) {
          throw new ConflictException(
            'A balance entry can be marked settled only when its open amount is zero',
          );
        }
        if (input.status !== 'settled' && openAmount.isZero()) {
          throw new ConflictException(
            'A zero-open balance entry must remain settled',
          );
        }
        const nextRevision = entry.revision + 1;
        await tx.finBalanceEntry.update({
          where: { id: entry.id },
          data: {
            status: input.status,
            note: this.optionalText(input.note) ?? entry.note,
            revision: nextRevision,
          },
        });
        const eventId = await this.createEvent(tx, {
          entry,
          operationId,
          eventType: 'status_updated',
          signedAmount: new Prisma.Decimal(0),
          openAmountAfter: openAmount,
          actor,
          detail: { previousStatus: entry.status, nextStatus: input.status },
        });
        const audit = await this.audit(tx, entry, actor, 'balance.status_updated', {
          previousStatus: entry.status,
          nextStatus: input.status,
          revision: nextRevision,
        });
        return {
          response: { entryId: entry.id, revision: nextRevision, eventId },
          audits: [audit],
        };
      },
    );
  }

  async reschedule(
    entryId: string,
    input: RescheduleBalanceEntryRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    const dueDate = this.requiredDate(input.dueDate, 'dueDate');
    return this.runOperation(
      'rescheduled',
      entryId,
      input,
      actor,
      operationKey,
      async (tx, entry, operationId) => {
        const openAmount = this.openAmount(entry);
        if (openAmount.isZero()) {
          throw new ConflictException('A settled balance cannot be rescheduled');
        }
        const nextRevision = entry.revision + 1;
        await tx.finBalanceEntry.update({
          where: { id: entry.id },
          data: {
            dueDate,
            status: 'scheduled',
            note: this.optionalText(input.note) ?? entry.note,
            reconciliationState: 'follow_up',
            revision: nextRevision,
          },
        });
        const eventId = await this.createEvent(tx, {
          entry,
          operationId,
          eventType: 'rescheduled',
          signedAmount: new Prisma.Decimal(0),
          openAmountAfter: openAmount,
          actor,
          detail: { previousDueDate: entry.dueDate, nextDueDate: dueDate },
        });
        const audit = await this.audit(tx, entry, actor, 'balance.rescheduled', {
          previousDueDate: entry.dueDate,
          nextDueDate: dueDate,
          revision: nextRevision,
        });
        return {
          response: { entryId: entry.id, revision: nextRevision, eventId },
          audits: [audit],
        };
      },
    );
  }

  async settle(
    entryId: string,
    input: SettleBalanceEntryRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    return this.settleWithEvidence(
      'settled',
      entryId,
      input,
      actor,
      operationKey,
      input.resolutionDocumentId ?? null,
    );
  }

  async confirmMatch(
    entryId: string,
    input: ConfirmBalanceMatchRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    return this.settleWithEvidence(
      'match_confirmed',
      entryId,
      input,
      actor,
      operationKey,
      input.candidateDocumentId,
    );
  }

  async updateFollowUp(
    entryId: string,
    input: UpdateBalanceFollowUpRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    const owner = this.requiredText(input.owner, 'owner');
    const nextFollowUpAt = this.requiredDate(
      input.nextFollowUpAt,
      'nextFollowUpAt',
    );
    if (!['normal', 'attention', 'critical'].includes(input.priority)) {
      throw new BadRequestException('Invalid follow-up priority');
    }
    return this.runOperation(
      'follow_up_updated',
      entryId,
      input,
      actor,
      operationKey,
      async (tx, entry, operationId) => {
        if (this.openAmount(entry).isZero()) {
          throw new ConflictException('A settled balance cannot receive a follow-up');
        }
        const nextRevision = entry.revision + 1;
        await tx.finBalanceEntry.update({
          where: { id: entry.id },
          data: {
            followUpOwner: owner,
            followUpPriority: input.priority,
            nextFollowUpAt,
            note: this.optionalText(input.note) ?? entry.note,
            reconciliationState: 'follow_up',
            revision: nextRevision,
          },
        });
        const eventId = await this.createEvent(tx, {
          entry,
          operationId,
          eventType: 'follow_up_updated',
          signedAmount: new Prisma.Decimal(0),
          openAmountAfter: this.openAmount(entry),
          actor,
          detail: { owner, priority: input.priority, nextFollowUpAt },
        });
        const audit = await this.audit(
          tx,
          entry,
          actor,
          'balance.follow_up_updated',
          { owner, priority: input.priority, nextFollowUpAt, revision: nextRevision },
        );
        return {
          response: { entryId: entry.id, revision: nextRevision, eventId },
          audits: [audit],
        };
      },
    );
  }

  async applyReturnCredit(
    returnId: string,
    actor: AuthUser,
    operationKey?: string,
    notes?: string,
  ): Promise<LedgerOperationResponse> {
    this.assertDatabase();
    this.assertUuid(returnId, 'returnId');
    const tenantId = this.assertActor(actor);
    const returnRecord = await this.prisma.returnRequest.findFirst({
      where: { id: returnId, tenantId },
    });
    if (!returnRecord) throw new NotFoundException('Return request not found');
    const balanceEntry = await this.prisma.finBalanceEntry.findFirst({
      where: {
        tenantId,
        sourceSalesOrderId: returnRecord.linkedOrderId,
        kind: 'receivable',
      },
      select: { id: true },
    });
    if (!balanceEntry) {
      throw new ConflictException(
        'Return credit requires the originating sales-order receivable',
      );
    }
    const request = {
      returnId,
      notes: this.optionalText(notes),
    } as { returnId: string; notes: string | null; expectedRevision?: number };
    return this.runOperation(
      'return_credit',
      balanceEntry.id,
      request,
      actor,
      operationKey,
      async (tx, entry, operationId) => {
        await this.lock(tx, `finance-return:${tenantId}:${returnId}`);
        const currentReturn = await tx.returnRequest.findFirst({
          where: { id: returnId, tenantId },
        });
        if (!currentReturn) throw new NotFoundException('Return request not found');
        const existingEvent = await tx.finBalanceEvent.findUnique({
          where: {
            tenantId_eventType_sourceType_sourceId: {
              tenantId,
              eventType: 'return_credit',
              sourceType: 'return',
              sourceId: returnId,
            },
          },
        });
        if (existingEvent) {
          return {
            response: {
              entryId: entry.id,
              revision: entry.revision,
              eventId: existingEvent.id,
            },
            audits: [],
          };
        }
        if (currentReturn.status !== 'received') {
          throw new ConflictException(
            `Return credit requires received status; current status is ${currentReturn.status}`,
          );
        }
        const creditAmount = this.returnCreditAmount(
          currentReturn.totalAmount,
          currentReturn.currencyCode,
        );
        if (currentReturn.currencyCode !== entry.currencyCode) {
          throw new ConflictException(
            `Return currency ${currentReturn.currencyCode} does not match receivable currency ${entry.currencyCode}`,
          );
        }
        const currentOpen = this.openAmount(entry);
        if (creditAmount.gt(currentOpen)) {
          throw new ConflictException(
            `Return credit (${creditAmount.toFixed(2)}) exceeds open receivable (${currentOpen.toFixed(2)})`,
          );
        }
        const nextOpen = currentOpen.sub(creditAmount);
        const nextRevision = entry.revision + 1;
        const now = new Date();
        const actorName = this.actorName(actor);
        const timeline = Array.isArray(currentReturn.timelineJson)
          ? [...currentReturn.timelineJson]
          : [];
        timeline.unshift({
          at: now.toISOString(),
          label: `Credit note issued: ${currentReturn.currencyCode} ${creditAmount.toFixed(2)}`,
          actor: actorName,
        });
        timeline.unshift({
          at: now.toISOString(),
          label: `Status: received → credited${notes?.trim() ? ` (${notes.trim()})` : ''}`,
          actor: actorName,
        });
        await tx.returnRequest.update({
          where: { id: currentReturn.id },
          data: {
            status: 'credited',
            creditNoteJson: {
              issued: true,
              amount: `${currentReturn.currencyCode} ${creditAmount.toFixed(2)}`,
              issuedAt: now.toISOString(),
            },
            timelineJson: this.json(timeline),
          },
        });
        await tx.finBalanceEntry.update({
          where: { id: entry.id },
          data: {
            amount: nextOpen.toFixed(2),
            openAmount: nextOpen,
            settledAmount: entry.settledAmount.add(creditAmount),
            status: nextOpen.isZero() ? 'settled' : 'scheduled',
            reconciliationState: nextOpen.isZero() ? 'resolved' : 'open',
            revision: nextRevision,
          },
        });
        const eventId = await this.createEvent(tx, {
          entry,
          operationId,
          eventType: 'return_credit',
          signedAmount: creditAmount.negated(),
          openAmountAfter: nextOpen,
          actor,
          sourceType: 'return',
          sourceId: returnId,
          sourceReturnId: returnId,
          detail: {
            returnNo: currentReturn.returnNo,
            previousOpenAmount: currentOpen.toFixed(2),
            creditAmount: creditAmount.toFixed(2),
          },
        });
        const balanceAudit = await this.audit(
          tx,
          entry,
          actor,
          'balance.return_credit_applied',
          {
            returnId,
            returnNo: currentReturn.returnNo,
            creditAmount: creditAmount.toFixed(2),
            openAmountAfter: nextOpen.toFixed(2),
          },
        );
        const returnAudit = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'return.credited',
            entityType: 'return',
            entityId: currentReturn.id,
            entityLabel: currentReturn.returnNo,
            detail: {
              balanceEntryId: entry.id,
              creditAmount: creditAmount.toFixed(2),
              currencyCode: currentReturn.currencyCode,
            },
          },
          randomUUID(),
          tx,
        );
        return {
          response: { entryId: entry.id, revision: nextRevision, eventId },
          audits: [balanceAudit, returnAudit],
        };
      },
    );
  }

  async recordFiscalDocument(
    fiscalDocumentId: string,
    actor: AuthUser,
  ): Promise<{
    entryId: string;
    revision: number;
    eventIds: string[];
  }> {
    this.assertDatabase();
    this.assertUuid(fiscalDocumentId, 'fiscalDocumentId');
    const tenantId = this.assertActor(actor);
    const outcome = await this.serializable(
      async (tx) => {
        await this.lock(
          tx,
          `finance-fiscal-document:${tenantId}:${fiscalDocumentId}`,
        );
        const fiscalDocument = await tx.fiscalDocument.findFirst({
          where: { id: fiscalDocumentId, tenantId, status: 'issued' },
        });
        if (!fiscalDocument) {
          throw new NotFoundException('Fiscal document not found');
        }
        if (fiscalDocument.entityType !== 'sales_order' || !fiscalDocument.entityId) {
          throw new ConflictException(
            'Fiscal document is not linked to a sales order',
          );
        }
        await this.lock(
          tx,
          `finance-sales-order:${tenantId}:${fiscalDocument.entityId}`,
        );
        const sourceOrder = await tx.salesOrder.findFirst({ where: { id: fiscalDocument.entityId, tenantId } });
        if (!sourceOrder) throw new NotFoundException('Source sales order not found');
        assertOperationalSalesOrder(sourceOrder);
        assertSalesOrderCustomerResolved(sourceOrder);
        const entry = (await tx.finBalanceEntry.findFirst({
          where: {
            tenantId,
            sourceSalesOrderId: fiscalDocument.entityId,
            kind: 'receivable',
          },
        })) as LedgerEntryRow | null;
        if (!entry) {
          throw new ConflictException(
            'Fiscal document requires the originating sales-order receivable',
          );
        }
        this.assertWritableEntry(entry);
        const eventIds: string[] = [];
        const audits: Array<
          Awaited<ReturnType<AuditService['recordEventDurably']>>
        > = [];
        const invoiceLike = [
          'invoice',
          'tax_invoice',
          'tax_invoice_receipt',
        ].includes(fiscalDocument.docType);
        const receiptLike = ['receipt', 'tax_invoice_receipt'].includes(
          fiscalDocument.docType,
        );
        let nextRevision = entry.revision;

        if (invoiceLike) {
          const existingInvoiceEvent = await tx.finBalanceEvent.findUnique({
            where: {
              tenantId_eventType_sourceType_sourceId: {
                tenantId,
                eventType: 'invoice_linked',
                sourceType: 'fiscal_document',
                sourceId: fiscalDocument.id,
              },
            },
          });
          if (!existingInvoiceEvent) {
            const eventId = await this.createEvent(tx, {
              entry,
              operationId: null,
              eventType: 'invoice_linked',
              signedAmount: new Prisma.Decimal(0),
              openAmountAfter: this.openAmount(entry),
              actor,
              sourceType: 'fiscal_document',
              sourceId: fiscalDocument.id,
              sourceFiscalDocumentId: fiscalDocument.id,
              detail: {
                docNo: fiscalDocument.docNo,
                docType: fiscalDocument.docType,
                totalAmount: fiscalDocument.totalAmount.toFixed(2),
              },
            });
            eventIds.push(eventId);
            audits.push(
              await this.audit(
                tx,
                entry,
                actor,
                'balance.invoice_linked',
                { fiscalDocumentId, documentNo: fiscalDocument.docNo },
              ),
            );
          } else {
            eventIds.push(existingInvoiceEvent.id);
          }
        }

        if (receiptLike) {
          const existingReceiptEvent = await tx.finBalanceEvent.findUnique({
            where: {
              tenantId_eventType_sourceType_sourceId: {
                tenantId,
                eventType: 'settled',
                sourceType: 'fiscal_document',
                sourceId: fiscalDocument.id,
              },
            },
          });
          if (!existingReceiptEvent) {
            if (fiscalDocument.currencyCode !== entry.currencyCode) {
              throw new ConflictException(
                `Receipt currency ${fiscalDocument.currencyCode} does not match receivable currency ${entry.currencyCode}`,
              );
            }
            const currentOpen = this.openAmount(entry);
            if (fiscalDocument.totalAmount.lte(0)) {
              throw new BadRequestException(
                'Receipt amount must be greater than zero',
              );
            }
            if (fiscalDocument.totalAmount.gt(currentOpen)) {
              throw new BadRequestException(
                `Receipt amount (${fiscalDocument.totalAmount.toFixed(2)}) exceeds open receivable (${currentOpen.toFixed(2)})`,
              );
            }
            const nextOpen = currentOpen.sub(fiscalDocument.totalAmount);
            nextRevision += 1;
            await tx.finBalanceEntry.update({
              where: { id: entry.id },
              data: {
                amount: nextOpen.toFixed(2),
                openAmount: nextOpen,
                settledAmount: entry.settledAmount.add(
                  fiscalDocument.totalAmount,
                ),
                status: nextOpen.isZero() ? 'settled' : 'scheduled',
                reconciliationState: nextOpen.isZero() ? 'resolved' : 'open',
                resolutionOutcome: 'paid',
                resolutionReason: 'customer_payment_received',
                revision: nextRevision,
              },
            });
            const eventId = await this.createEvent(tx, {
              entry,
              operationId: null,
              eventType: 'settled',
              signedAmount: fiscalDocument.totalAmount.negated(),
              openAmountAfter: nextOpen,
              actor,
              sourceType: 'fiscal_document',
              sourceId: fiscalDocument.id,
              sourceFiscalDocumentId: fiscalDocument.id,
              detail: {
                docNo: fiscalDocument.docNo,
                docType: fiscalDocument.docType,
                previousOpenAmount: currentOpen.toFixed(2),
                receiptAmount: fiscalDocument.totalAmount.toFixed(2),
              },
            });
            eventIds.push(eventId);
            audits.push(
              await this.audit(
                tx,
                entry,
                actor,
                'balance.receipt_applied',
                {
                  fiscalDocumentId,
                  documentNo: fiscalDocument.docNo,
                  receiptAmount: fiscalDocument.totalAmount.toFixed(2),
                  openAmountAfter: nextOpen.toFixed(2),
                },
              ),
            );
          } else {
            eventIds.push(existingReceiptEvent.id);
          }
        }
        return { entryId: entry.id, revision: nextRevision, eventIds, audits };
      },
    );
    for (const audit of outcome.audits) this.auditService.rememberEvent(audit);
    return {
      entryId: outcome.entryId,
      revision: outcome.revision,
      eventIds: outcome.eventIds,
    };
  }

  async openDiscrepancy(
    entryId: string,
    input: OpenBalanceDiscrepancyRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    const allowed = new Set([
      'amount',
      'currency',
      'payment_evidence',
      'document',
      'counterparty',
      'other',
    ]);
    if (!allowed.has(input.discrepancyType)) {
      throw new BadRequestException('Invalid discrepancy type');
    }
    const description = this.requiredText(input.description, 'description');
    const owner = this.requiredText(input.owner, 'owner');
    return this.runOperation(
      'discrepancy_opened',
      entryId,
      input,
      actor,
      operationKey,
      async (tx, entry, operationId) => {
        const discrepancyId = randomUUID();
        const nextRevision = entry.revision + 1;
        await tx.finBalanceDiscrepancy.create({
          data: {
            id: discrepancyId,
            tenantId: entry.tenantId,
            balanceEntryId: entry.id,
            openedOperationId: operationId,
            discrepancyType: input.discrepancyType,
            description,
            owner,
            openedByUserId: actor.id,
            openedByName: this.actorName(actor),
            updatedAt: new Date(),
          },
        });
        await tx.finBalanceEntry.update({
          where: { id: entry.id },
          data: {
            reconciliationState: 'evidence_pending',
            revision: nextRevision,
          },
        });
        const eventId = await this.createEvent(tx, {
          entry,
          operationId,
          eventType: 'discrepancy_opened',
          signedAmount: new Prisma.Decimal(0),
          openAmountAfter: this.openAmount(entry),
          actor,
          sourceType: 'balance_discrepancy',
          sourceId: discrepancyId,
          detail: { discrepancyType: input.discrepancyType, description, owner },
        });
        const audit = await this.audit(
          tx,
          entry,
          actor,
          'balance.discrepancy_opened',
          { discrepancyId, discrepancyType: input.discrepancyType, owner },
        );
        return {
          response: {
            entryId: entry.id,
            revision: nextRevision,
            eventId,
            discrepancyId,
          },
          audits: [audit],
        };
      },
    );
  }

  async resolveDiscrepancy(
    entryId: string,
    discrepancyId: string,
    input: ResolveBalanceDiscrepancyRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LedgerOperationResponse> {
    this.assertUuid(discrepancyId, 'discrepancyId');
    const resolution = this.requiredText(input.resolution, 'resolution');
    return this.runOperation(
      'discrepancy_resolved',
      entryId,
      { discrepancyId, ...input } as ResolveBalanceDiscrepancyRequest & {
        discrepancyId: string;
      },
      actor,
      operationKey,
      async (tx, entry, operationId) => {
        await this.lock(tx, `finance-discrepancy:${entry.tenantId}:${discrepancyId}`);
        const discrepancy = await tx.finBalanceDiscrepancy.findFirst({
          where: { id: discrepancyId, balanceEntryId: entry.id, tenantId: entry.tenantId },
        });
        if (!discrepancy) {
          throw new NotFoundException('Balance discrepancy not found');
        }
        if (discrepancy.status !== 'open') {
          throw new ConflictException('Balance discrepancy is already resolved');
        }
        if (
          input.expectedDiscrepancyRevision !== undefined &&
          input.expectedDiscrepancyRevision !== discrepancy.revision
        ) {
          throw new ConflictException(
            `Balance discrepancy revision is stale: expected ${input.expectedDiscrepancyRevision}, current ${discrepancy.revision}`,
          );
        }
        const document = await this.requireEvidenceDocument(
          tx,
          entry,
          input.evidenceDocumentId,
        );
        const now = new Date();
        await tx.finBalanceDiscrepancy.update({
          where: { id: discrepancy.id },
          data: {
            status: 'resolved',
            resolution,
            evidenceDocumentId: document.id,
            evidenceDocumentNo: document.documentNo,
            resolvedOperationId: operationId,
            resolvedByUserId: actor.id,
            resolvedByName: this.actorName(actor),
            resolvedAt: now,
            revision: { increment: 1 },
          },
        });
        const remainingOpen = await tx.finBalanceDiscrepancy.count({
          where: {
            tenantId: entry.tenantId,
            balanceEntryId: entry.id,
            status: 'open',
            id: { not: discrepancy.id },
          },
        });
        const nextRevision = entry.revision + 1;
        const nextState =
          remainingOpen > 0
            ? 'evidence_pending'
            : this.openAmount(entry).isZero()
              ? 'resolved'
              : 'open';
        await tx.finBalanceEntry.update({
          where: { id: entry.id },
          data: { reconciliationState: nextState, revision: nextRevision },
        });
        const eventId = await this.createEvent(tx, {
          entry,
          operationId,
          eventType: 'discrepancy_resolved',
          signedAmount: new Prisma.Decimal(0),
          openAmountAfter: this.openAmount(entry),
          actor,
          sourceType: 'balance_discrepancy',
          sourceId: discrepancy.id,
          evidenceDocumentId: document.id,
          evidenceDocumentNo: document.documentNo,
          detail: { resolution, remainingOpenDiscrepancies: remainingOpen },
        });
        const audit = await this.audit(
          tx,
          entry,
          actor,
          'balance.discrepancy_resolved',
          { discrepancyId, evidenceDocumentId: document.id, resolution },
        );
        return {
          response: {
            entryId: entry.id,
            revision: nextRevision,
            eventId,
            discrepancyId,
          },
          audits: [audit],
        };
      },
    );
  }

  private async settleWithEvidence(
    kind: 'settled' | 'match_confirmed',
    entryId: string,
    input: SettleBalanceEntryRequest | ConfirmBalanceMatchRequest,
    actor: AuthUser,
    operationKey: string | undefined,
    evidenceDocumentId: string | null,
  ): Promise<LedgerOperationResponse> {
    const remainingAmount = this.money(input.remainingAmount, 'remainingAmount');
    return this.runOperation(
      kind,
      entryId,
      input,
      actor,
      operationKey,
      (tx, entry, operationId) => this.applySettlement(tx, entry, actor, operationId, remainingAmount, input, kind, evidenceDocumentId),
    );
  }

  async settleTradePayment(
    tx: Tx, entryId: string, expectedRevision: number, actor: AuthUser,
    payment: { id: string; date: Date; amount: Prisma.Decimal; currencyCode: string; companyId: string; direction: string },
  ): Promise<OperationResult> {
    const tenantId = this.assertActor(actor);
    await lockFinanceEntry(tx, tenantId, entryId);
    // Fiscal receipts lock the originating order. Hold the ledger row as well so
    // a concurrent receipt cannot change its open amount between read and write.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM fin_balance_entries WHERE id = ${entryId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`);
    const entry = await tx.finBalanceEntry.findFirst({ where: { tenantId, id: entryId } });
    const incoming = payment.direction === 'incoming';
    if (!entry || entry.companyId !== payment.companyId || entry.kind !== (incoming ? 'receivable' : 'payable') || entry.currencyCode !== payment.currencyCode) {
      throw new ConflictException('Select a same-party balance in the payment currency and direction.');
    }
    this.assertWritableEntry(entry);
    await this.assertSourceOrder(tx, entry);
    if (entry.revision !== expectedRevision) throw new ConflictException('The balance changed. Review the current balance and settlements.');
    if (payment.amount.gt(this.openAmount(entry))) throw new ConflictException('Payment exceeds the open balance.');
    return this.applySettlement(tx, entry, actor, null, this.openAmount(entry).sub(payment.amount), {
      outcome: 'paid', reason: incoming ? 'customer_payment_received' : 'supplier_payment_sent',
    }, 'settled', null, payment);
  }

  private async applySettlement(
    tx: Tx, entry: LedgerEntryRow, actor: AuthUser, operationId: string | null, remainingAmount: Prisma.Decimal,
    input: Pick<SettleBalanceEntryRequest, 'outcome' | 'reason' | 'note'>,
    kind: 'settled' | 'match_confirmed', evidenceDocumentId: string | null, payment?: { id: string; date: Date },
  ): Promise<OperationResult> {
    const currentOpen = this.openAmount(entry);
    if (remainingAmount.isNegative() || remainingAmount.gt(currentOpen)) {
      throw new BadRequestException(
        `Remaining amount (${remainingAmount.toFixed(2)}) cannot exceed the current open amount (${currentOpen.toFixed(2)})`,
      );
    }
    const evidence = evidenceDocumentId
      ? await this.requireEvidenceDocument(
          tx,
          entry,
          evidenceDocumentId,
          kind === 'match_confirmed',
        )
      : null;
    const settledDelta = currentOpen.sub(remainingAmount);
    if (settledDelta.isZero()) {
      throw new ConflictException('Settlement does not change the open amount');
    }
    const nextRevision = entry.revision + 1;
    const nextStatus = remainingAmount.isZero() ? 'settled' : 'scheduled';
    const nextState = remainingAmount.isZero()
      ? evidence
        ? 'resolved'
        : 'evidence_pending'
      : evidence
        ? 'follow_up'
        : 'evidence_pending';
    await tx.finBalanceEntry.update({
      where: { id: entry.id },
      data: {
        amount: remainingAmount.toFixed(2),
        openAmount: remainingAmount,
        settledAmount: entry.settledAmount.add(settledDelta),
        status: nextStatus,
        note: this.optionalText(input.note) ?? entry.note,
        resolutionOutcome: input.outcome,
        resolutionReason: input.reason,
        resolutionDocumentId: evidence?.id ?? null,
        resolutionDocumentNo: evidence?.documentNo ?? null,
        reconciliationState: nextState,
        revision: nextRevision,
      },
    });
    const eventId = await this.createEvent(tx, {
      entry,
      operationId,
      ...(payment && { sourceType: 'direct_trade_payment', sourceId: payment.id }),
      eventType: 'settled',
      signedAmount: settledDelta.negated(),
      openAmountAfter: remainingAmount,
      actor,
      evidenceDocumentId: evidence?.id ?? null,
      evidenceDocumentNo: evidence?.documentNo ?? null,
      detail: {
        previousOpenAmount: currentOpen.toFixed(2),
        remainingAmount: remainingAmount.toFixed(2),
        outcome: input.outcome,
        reason: input.reason,
        ...(payment && { paymentDate: payment.date.toISOString().slice(0, 10) }),
        matchingConfirmed: kind === 'match_confirmed',
      },
    });
    const audit = await this.audit(
      tx,
      entry,
      actor,
      kind === 'match_confirmed'
        ? 'balance.match_confirmed'
        : 'balance.settled',
      {
        previousOpenAmount: currentOpen.toFixed(2),
        remainingAmount: remainingAmount.toFixed(2),
        settledAmount: settledDelta.toFixed(2),
        evidenceDocumentId: evidence?.id ?? null,
        revision: nextRevision,
      },
    );
    return {
      response: { entryId: entry.id, revision: nextRevision, eventId },
      audits: [audit],
    };
  }

  private async assertSourceOrder(tx: Tx, entry: LedgerEntryRow) {
    if (!entry.sourceSalesOrderId) return;
    const order = await tx.salesOrder.findFirst({ where: { id: entry.sourceSalesOrderId, tenantId: entry.tenantId } });
    if (!order) throw new NotFoundException('Source sales order not found');
    assertOperationalSalesOrder(order);
    assertSalesOrderCustomerResolved(order);
  }

  private async runOperation(
    kind: string,
    entryId: string,
    request: { expectedRevision?: number },
    actor: AuthUser,
    operationKey: string | undefined,
    handler: (
      tx: Tx,
      entry: LedgerEntryRow,
      operationId: string,
    ) => Promise<OperationResult>,
  ): Promise<LedgerOperationResponse> {
    this.assertDatabase();
    this.assertUuid(entryId, 'entryId');
    const tenantId = this.assertActor(actor);
    const key = this.operationKey(operationKey);
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(request));
    const outcome = await this.serializable(
      async (tx) => {
        await this.lock(
          tx,
          `finance-operation:${tenantId}:${actor.id}:${entryId.toLowerCase()}:${kind}:${operationKeyHash}`,
        );
        const existing = await tx.finBalanceOperation.findUnique({
          where: {
            tenantId_actorUserId_balanceEntryId_kind_operationKeyHash: {
              tenantId,
              actorUserId: actor.id,
              balanceEntryId: entryId,
              kind,
              operationKeyHash,
            },
          },
        });
        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new ConflictException(
              'Idempotency key was already used with a different finance request',
            );
          }
          return {
            response: existing.responseJson as unknown as LedgerOperationResponse,
            audits: [],
          };
        }
        await lockFinanceEntry(tx, tenantId, entryId);
        const entry = (await tx.finBalanceEntry.findFirst({
          where: { id: entryId, tenantId },
        })) as LedgerEntryRow | null;
        if (!entry) throw new NotFoundException('Balance entry not found');
        this.assertWritableEntry(entry);
        await this.assertSourceOrder(tx, entry);
        if (
          request.expectedRevision !== undefined &&
          request.expectedRevision !== entry.revision
        ) {
          throw new ConflictException(
            `Balance revision is stale: expected ${request.expectedRevision}, current ${entry.revision}`,
          );
        }
        const operationId = randomUUID();
        await tx.finBalanceOperation.create({
          data: {
            id: operationId,
            tenantId,
            balanceEntryId: entry.id,
            actorUserId: actor.id,
            kind,
            operationKeyHash,
            requestHash,
            expectedRevision: request.expectedRevision,
            responseJson: { state: 'pending' },
          },
        });
        const result = await handler(tx, entry, operationId);
        await tx.finBalanceOperation.update({
          where: { id: operationId },
          data: { responseJson: this.json(result.response) },
        });
        return result;
      },
    );
    for (const audit of outcome.audits) this.auditService.rememberEvent(audit);
    return outcome.response;
  }

  private async createEvent(
    tx: Tx,
    input: {
      entry: LedgerEntryRow;
      operationId: string | null;
      eventType: string;
      signedAmount: Prisma.Decimal;
      openAmountAfter: Prisma.Decimal;
      actor: AuthUser;
      sourceType?: string;
      sourceId?: string;
      evidenceDocumentId?: string | null;
      evidenceDocumentNo?: string | null;
      sourceReturnId?: string | null;
      sourceFiscalDocumentId?: string | null;
      detail: Record<string, unknown>;
    },
  ): Promise<string> {
    const eventId = randomUUID();
    await tx.finBalanceEvent.create({
      data: {
        id: eventId,
        tenantId: input.entry.tenantId,
        balanceEntryId: input.entry.id,
        operationId: input.operationId,
        eventType: input.eventType,
        signedAmount: input.signedAmount,
        currencyCode: input.entry.currencyCode,
        openAmountAfter: input.openAmountAfter,
        sourceType: input.sourceType ?? 'balance_operation',
        sourceId: input.sourceId ?? input.operationId ?? eventId,
        sourceNo: input.entry.referenceNo,
        evidenceDocumentId: input.evidenceDocumentId ?? null,
        evidenceDocumentNo: input.evidenceDocumentNo ?? null,
        sourceReturnId: input.sourceReturnId ?? null,
        sourceFiscalDocumentId: input.sourceFiscalDocumentId ?? null,
        actorUserId: input.actor.id,
        actorName: this.actorName(input.actor),
        occurredAt: new Date(),
        detailJson: this.json(input.detail),
      },
    });
    return eventId;
  }

  private async requireEvidenceDocument(
    tx: Tx,
    entry: LedgerEntryRow,
    documentId: string,
    allowSameTenantSource = false,
  ) {
    this.assertUuid(documentId, 'evidenceDocumentId');
    const document = await tx.docLinkedDocument.findFirst({
      where: {
        id: documentId,
        tenantId: entry.tenantId,
        ...(allowSameTenantSource
          ? {}
          : { entityType: 'balance_entry', entityId: entry.id }),
      },
      select: {
        id: true,
        documentNo: true,
        title: true,
        entityType: true,
      },
    });
    if (!document) {
      throw new BadRequestException(
        'Evidence document must belong to this balance entry',
      );
    }
    if (allowSameTenantSource) {
      const referenceSuffix = entry.referenceNo.match(/(\d+)$/)?.[1] ?? '';
      const title = document.title.toLowerCase();
      const eligible =
        document.entityType === entry.referenceType ||
        (referenceSuffix !== '' &&
          document.documentNo.includes(referenceSuffix)) ||
        [entry.companyName, entry.referenceNo].some((value) => {
          const term = value.trim().toLowerCase();
          return term.length > 0 && title.includes(term);
        });
      if (!eligible) {
        throw new BadRequestException(
          'Evidence document is not an eligible reconciliation candidate',
        );
      }
    }
    return document;
  }

  private audit(
    tx: Tx,
    entry: LedgerEntryRow,
    actor: AuthUser,
    action: string,
    detail: Record<string, unknown>,
  ) {
    return this.auditService.recordEventDurably(
      {
        actorUserId: actor.id,
        actorLogin: actor.login,
        action,
        entityType: 'balance_entry',
        entityId: entry.id,
        entityLabel: entry.referenceNo,
        detail: {
          ...detail,
          companyId: entry.companyId,
          companyName: entry.companyName,
        },
      },
      randomUUID(),
      tx,
    );
  }

  private openAmount(entry: LedgerEntryRow): Prisma.Decimal {
    return entry.openAmount ?? this.money(entry.amount, 'entry.amount');
  }

  private money(value: unknown, field: string): Prisma.Decimal {
    return new Prisma.Decimal(normalizeMoneyInput(value, field));
  }

  private returnCreditAmount(
    value: string | null,
    currencyCode: string,
  ): Prisma.Decimal {
    if (!value) throw new ConflictException('Return has no credit amount');
    const normalized = value
      .replace(new RegExp(currencyCode, 'gi'), '')
      .replace(/[^0-9.,-]/g, '')
      .trim();
    const amount = this.money(normalized, 'return.totalAmount');
    if (amount.lte(0)) {
      throw new ConflictException('Return credit amount must be greater than zero');
    }
    return amount;
  }

  private requiredText(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${field} is required`);
    }
    return value.trim();
  }

  private optionalText(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private requiredDate(value: unknown, field: string): string {
    const date = this.requiredText(value, field);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException(`${field} must be in YYYY-MM-DD format`);
    }
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new BadRequestException(`${field} must be a valid calendar date`);
    }
    return date;
  }

  private assertDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ConflictException('Finance ledger requires PostgreSQL');
    }
  }

  private assertActor(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    this.assertUuid(actor.id, 'actor.id');
    return tenantId;
  }

  private operationKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length < 8 || key.length > 200) {
      throw new BadRequestException(
        'Idempotency-Key header must contain 8-200 characters',
      );
    }
    return key;
  }

  private assertUuid(value: unknown, field: string): asserts value is string {
    if (
      typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    ) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  private actorName(actor: AuthUser): string {
    return actor.displayName || actor.login;
  }

  private assertWritableEntry(entry: LedgerEntryRow): void {
    if (entry.status === 'cancelled') {
      throw new ConflictException('A cancelled balance entry is read-only');
    }
  }

  private async lock(tx: Tx, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
    );
  }

  private async serializable<T>(
    handler: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.prisma.$transaction(handler, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        lastError = error;
        if (!this.isRetryableTransactionError(error) || attempt === 3) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  private isRetryableTransactionError(error: unknown): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === 'P2034' || error.code === 'P2002')
    );
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private json(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }
}
