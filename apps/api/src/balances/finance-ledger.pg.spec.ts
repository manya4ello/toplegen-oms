import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { FinanceLedgerService } from './finance-ledger.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U18_FINANCE_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('finance ledger PostgreSQL contract', () => {
  const tenantId = `u18-finance-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u18-finance@example.test',
    displayName: 'U18 Finance',
    roles: ['finance'],
    permissions: ['balances.read', 'balances.write'],
  };
  const companyId = randomUUID();
  const salesOrderId = randomUUID();
  const balanceEntryId = randomUUID();
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  let prisma: PrismaService;
  let service: FinanceLedgerService;
  let connected = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    service = new FinanceLedgerService(
      prisma,
      tenantContext as never,
      audit,
    );

    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: 'Disposable U18 Customer Ltd',
        displayName: 'Disposable U18 Customer',
      },
    });
    await prisma.salesOrder.create({
      data: {
        id: salesOrderId,
        tenantId,
        orderNo: `SO-U18-${salesOrderId}`,
        status: 'confirmed',
        companyId,
        customerCompanyName: 'Disposable U18 Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 1000.00',
        promisedDate: '2099-12-31',
        linkedQuotationNo: '',
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'DAP',
        balanceSummary: 'Disposable U18 receivable.',
        nextAction: 'Reconcile finance evidence.',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'U18-SOURCE',
        approvalContextJson: { decision: 'approved' },
        commitmentSnapshotJson: { total: 1000 },
        linesJson: [],
        fulfillmentJson: {},
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
        confirmedAt: new Date(),
        confirmedByUserId: actor.id,
        pricesLockedAt: new Date(),
      },
    });
    await prisma.finBalanceEntry.create({
      data: {
        id: balanceEntryId,
        tenantId,
        companyId,
        companyName: 'Disposable U18 Customer',
        kind: 'receivable',
        referenceType: 'sales_order',
        referenceNo: `SO-U18-${salesOrderId}`,
        currencyCode: 'USD',
        amount: '1000.00',
        originalAmount: 1000,
        openAmount: 1000,
        settledAmount: 0,
        revision: 0,
        dueDate: '2099-12-31',
        status: 'current',
        note: 'Disposable U18 receivable.',
        reconciliationState: 'open',
        sourceSalesOrderId: salesOrderId,
      },
    });
    await prisma.finBalanceEvent.create({
      data: {
        id: randomUUID(),
        tenantId,
        balanceEntryId,
        eventType: 'obligation_created',
        signedAmount: 1000,
        currencyCode: 'USD',
        openAmountAfter: 1000,
        sourceType: 'sales_order',
        sourceId: salesOrderId,
        sourceNo: `SO-U18-${salesOrderId}`,
        actorUserId: actor.id,
        actorName: actor.displayName,
        occurredAt: new Date(),
        detailJson: { testFixture: true },
      },
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.finBalanceDiscrepancy.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEvent.deleteMany({ where: { tenantId } });
      await prisma.finBalanceOperation.deleteMany({ where: { tenantId } });
      await prisma.finVatRecovery.deleteMany({ where: { tenantId } });
      await prisma.finLiquiditySnapshot.deleteMany({ where: { tenantId } });
      await prisma.docLinkedDocument.deleteMany({ where: { tenantId } });
      await prisma.fiscalDocument.deleteMany({ where: { tenantId } });
      await prisma.returnRequest.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEntry.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.$disconnect();
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('settles once under concurrent retry and rejects stale or excessive amounts', async () => {
    const request = {
      remainingAmount: '700,00',
      outcome: 'paid' as const,
      reason: 'customer_payment_received' as const,
      expectedRevision: 0,
    };
    const [left, right] = await Promise.all([
      service.settle(balanceEntryId, request, actor, 'settle-u18-same-key'),
      service.settle(balanceEntryId, request, actor, 'settle-u18-same-key'),
    ]);
    expect(left).toEqual(right);
    const entry = await prisma.finBalanceEntry.findUniqueOrThrow({
      where: { id: balanceEntryId },
    });
    expect(entry.openAmount.toFixed(2)).toBe('700.00');
    expect(entry.settledAmount.toFixed(2)).toBe('300.00');
    expect(entry.revision).toBe(1);
    expect(
      await prisma.finBalanceOperation.count({
        where: { tenantId, balanceEntryId, kind: 'settled' },
      }),
    ).toBe(1);
    expect(
      await prisma.finBalanceEvent.count({
        where: { tenantId, balanceEntryId, eventType: 'settled' },
      }),
    ).toBe(1);

    await expect(
      service.settle(
        balanceEntryId,
        { ...request, remainingAmount: '600.00' },
        actor,
        'settle-u18-same-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.settle(
        balanceEntryId,
        { ...request, remainingAmount: '800.00', expectedRevision: 1 },
        actor,
        'settle-u18-over-amount',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('links invoices and applies a receipt exactly once', async () => {
    const invoiceId = randomUUID();
    await prisma.fiscalDocument.create({
      data: {
        id: invoiceId,
        tenantId,
        provider: 'u18-test',
        externalId: `invoice-${invoiceId}`,
        docType: 'tax_invoice',
        docNo: `INV-U18-${invoiceId}`,
        entityType: 'sales_order',
        entityId: salesOrderId,
        entityNo: `SO-U18-${salesOrderId}`,
        companyId,
        companyName: 'Disposable U18 Customer',
        currencyCode: 'USD',
        totalAmount: 700,
        issuedAt: new Date(),
        rawJson: { testFixture: true },
      },
    });
    await Promise.all([
      service.recordFiscalDocument(invoiceId, actor),
      service.recordFiscalDocument(invoiceId, actor),
    ]);
    expect(
      await prisma.finBalanceEvent.count({
        where: {
          tenantId,
          eventType: 'invoice_linked',
          sourceFiscalDocumentId: invoiceId,
        },
      }),
    ).toBe(1);

    const receiptId = randomUUID();
    await prisma.fiscalDocument.create({
      data: {
        id: receiptId,
        tenantId,
        provider: 'u18-test',
        externalId: `receipt-${receiptId}`,
        docType: 'receipt',
        docNo: `REC-U18-${receiptId}`,
        entityType: 'sales_order',
        entityId: salesOrderId,
        entityNo: `SO-U18-${salesOrderId}`,
        companyId,
        companyName: 'Disposable U18 Customer',
        currencyCode: 'USD',
        totalAmount: 200,
        issuedAt: new Date(),
        rawJson: { testFixture: true },
      },
    });
    await Promise.all([
      service.recordFiscalDocument(receiptId, actor),
      service.recordFiscalDocument(receiptId, actor),
    ]);
    const entry = await prisma.finBalanceEntry.findUniqueOrThrow({
      where: { id: balanceEntryId },
    });
    expect(entry.openAmount.toFixed(2)).toBe('500.00');
    expect(entry.settledAmount.toFixed(2)).toBe('500.00');
    expect(
      await prisma.finBalanceEvent.count({
        where: {
          tenantId,
          eventType: 'settled',
          sourceFiscalDocumentId: receiptId,
        },
      }),
    ).toBe(1);
  });

  it('applies a return credit transactionally and exactly once', async () => {
    const returnId = randomUUID();
    await prisma.returnRequest.create({
      data: {
        id: returnId,
        tenantId,
        returnNo: `RMA-U18-${returnId}`,
        status: 'received',
        customerCompanyName: 'Disposable U18 Customer',
        responsibleUser: actor.displayName,
        linkedOrderNo: `SO-U18-${salesOrderId}`,
        linkedOrderId: salesOrderId,
        totalAmount: 'USD 150.00',
        currencyCode: 'USD',
        linesJson: [],
        creditNoteJson: { issued: false },
        timelineJson: [],
      },
    });
    const [left, right] = await Promise.all([
      service.applyReturnCredit(returnId, actor, 'return-u18-same-key'),
      service.applyReturnCredit(returnId, actor, 'return-u18-same-key'),
    ]);
    expect(left).toEqual(right);
    const [entry, returnRecord] = await Promise.all([
      prisma.finBalanceEntry.findUniqueOrThrow({ where: { id: balanceEntryId } }),
      prisma.returnRequest.findUniqueOrThrow({ where: { id: returnId } }),
    ]);
    expect(entry.openAmount.toFixed(2)).toBe('350.00');
    expect(returnRecord.status).toBe('credited');
    expect(
      await prisma.finBalanceEvent.count({
        where: { tenantId, eventType: 'return_credit', sourceReturnId: returnId },
      }),
    ).toBe(1);
  });

  it('rejects an unrelated document as a reconciliation match', async () => {
    const current = await prisma.finBalanceEntry.findUniqueOrThrow({
      where: { id: balanceEntryId },
    });
    const unrelatedDocumentId = randomUUID();
    await prisma.docLinkedDocument.create({
      data: {
        id: unrelatedDocumentId,
        tenantId,
        entityType: 'purchase_order',
        entityId: randomUUID(),
        documentType: 'packing_list',
        documentNo: 'UNRELATED-PACKING-DOCUMENT',
        title: 'Unrelated supplier packing list',
        status: 'received',
        fileCount: 1,
        updatedAtText: new Date().toISOString(),
      },
    });

    await expect(
      service.confirmMatch(
        balanceEntryId,
        {
          candidateDocumentId: unrelatedDocumentId,
          remainingAmount: '0.00',
          outcome: 'paid',
          reason: 'customer_payment_received',
          expectedRevision: current.revision,
        },
        actor,
        'match-u18-unrelated-document',
      ),
    ).rejects.toThrow('eligible reconciliation candidate');
  });

  it('retains owner, evidence and revisions through discrepancy closure', async () => {
    const current = await prisma.finBalanceEntry.findUniqueOrThrow({
      where: { id: balanceEntryId },
    });
    const opened = await service.openDiscrepancy(
      balanceEntryId,
      {
        discrepancyType: 'payment_evidence',
        description: 'Bank reference is missing from the receipt packet.',
        owner: 'Finance desk',
        expectedRevision: current.revision,
      },
      actor,
      'discrepancy-u18-open',
    );
    const evidenceDocumentId = randomUUID();
    await prisma.docLinkedDocument.create({
      data: {
        id: evidenceDocumentId,
        tenantId,
        entityType: 'balance_entry',
        entityId: balanceEntryId,
        documentType: 'payment_evidence',
        documentNo: `BANK-U18-${evidenceDocumentId}`,
        title: 'Bank payment evidence',
        status: 'received',
        fileCount: 1,
        updatedAtText: new Date().toISOString(),
      },
    });
    const resolved = await service.resolveDiscrepancy(
      balanceEntryId,
      opened.discrepancyId!,
      {
        resolution: 'Matched the bank reference to the customer receipt.',
        evidenceDocumentId,
        expectedRevision: opened.revision,
        expectedDiscrepancyRevision: 1,
      },
      actor,
      'discrepancy-u18-resolve',
    );
    const discrepancy = await prisma.finBalanceDiscrepancy.findUniqueOrThrow({
      where: { id: opened.discrepancyId },
    });
    expect(resolved.revision).toBe(opened.revision + 1);
    expect(discrepancy.status).toBe('resolved');
    expect(discrepancy.owner).toBe('Finance desk');
    expect(discrepancy.evidenceDocumentId).toBe(evidenceDocumentId);
    expect(discrepancy.resolvedByUserId).toBe(actor.id);
  });
});
