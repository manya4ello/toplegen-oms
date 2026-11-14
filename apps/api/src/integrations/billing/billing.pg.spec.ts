import { randomUUID } from 'node:crypto';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser } from '../../auth/auth.types';
import { PrismaService } from '../../database/prisma.service';
import { BillingService } from './billing.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U18_BILLING_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('billing fiscal-document PostgreSQL contract', () => {
  const tenantId = `u18-billing-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u18-billing@example.test',
    displayName: 'U18 Billing',
    roles: ['finance'],
    permissions: ['sales_order.read', 'balances.write'],
  };
  const salesOrderId = randomUUID();
  const orderNo = `SO-U18-BILL-${salesOrderId}`;
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  let prisma: PrismaService;
  let service: BillingService;
  let connected = false;
  const createDocument = jest.fn();
  const recordFiscalDocument = jest.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    service = new BillingService(
      prisma,
      {
        authenticate: jest.fn().mockResolvedValue({ cid: 'u18-fixture' }),
        createDocument,
        getDocument: jest.fn().mockRejectedValue(new Error('fixture detail unavailable')),
      } as never,
      {
        getCredentials: jest.fn().mockResolvedValue({
          cid: 'u18-fixture',
          apiToken: 'fixture-token',
        }),
      } as never,
      { recordFiscalDocument } as never,
    );
    await prisma.salesOrder.create({
      data: {
        id: salesOrderId,
        tenantId,
        orderNo,
        status: 'confirmed',
        customerCompanyName: 'Disposable U18 Billing Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'ILS',
        totalAmount: 'ILS 1000.00',
        promisedDate: '2099-12-31',
        linkedQuotationNo: '',
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'DAP',
        balanceSummary: 'Disposable U18 billing context.',
        nextAction: 'Issue tax document.',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'U18-BILLING-SOURCE',
        approvalContextJson: { decision: 'approved' },
        commitmentSnapshotJson: { total: 1000 },
        linesJson: [
          {
            requestedText: 'U18 billed item',
            productName: 'U18 billed item',
            quantity: 2,
            unitPrice: 500,
          },
        ],
        fulfillmentJson: {},
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
        confirmedAt: new Date(),
        confirmedByUserId: actor.id,
        pricesLockedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.finVatRecovery.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEvent.deleteMany({ where: { tenantId } });
      await prisma.fiscalDocumentOperation.deleteMany({ where: { tenantId } });
      await prisma.fiscalDocument.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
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

  beforeEach(() => {
    createDocument.mockReset();
    recordFiscalDocument.mockClear();
  });

  it('submits one provider document under concurrent retry and replays the durable result', async () => {
    createDocument.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        status: true,
        doc_id: `invoice-${salesOrderId}`,
        doc_no: 'U18-INV-1',
        doc_url: 'https://example.test/u18-invoice',
      };
    });

    const attempts = await Promise.allSettled([
      service.createTaxDocument(
        tenantId,
        { orderId: salesOrderId, reason: 'shipped' },
        actor,
        'u18-billing-invoice-key',
      ),
      service.createTaxDocument(
        tenantId,
        { orderId: salesOrderId, reason: 'shipped' },
        actor,
        'u18-billing-invoice-key',
      ),
    ]);
    expect(attempts.filter((result) => result.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    const results = attempts
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);
    if (results.length === 2) expect(results[0]).toEqual(results[1]);
    expect(results[0]?.totalAmount).toBe(1000);
    const rejected = attempts.find((result) => result.status === 'rejected');
    if (rejected?.status === 'rejected') {
      expect(rejected.reason).toBeInstanceOf(ConflictException);
    }
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(
      await prisma.fiscalDocument.count({ where: { tenantId, entityId: salesOrderId } }),
    ).toBe(1);
    const savedDocument = await prisma.fiscalDocument.findFirstOrThrow({
      where: { tenantId, entityId: salesOrderId, docType: 'tax_invoice' },
    });
    expect(savedDocument.totalAmount.toFixed(2)).toBe('1000.00');

    const replay = await service.createTaxDocument(
      tenantId,
      { orderId: salesOrderId, reason: 'shipped' },
      actor,
      'u18-billing-invoice-key',
    );
    expect(replay.docNo).toBe('U18-INV-1');
    expect(createDocument).toHaveBeenCalledTimes(1);
  });

  it('keeps an unknown provider outcome as a hard no-resend gate', async () => {
    createDocument.mockRejectedValueOnce(new Error('provider timeout'));
    await expect(
      service.createTaxDocument(
        tenantId,
        { orderId: salesOrderId, reason: 'paid' },
        actor,
        'u18-billing-receipt-key',
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    const operation = await prisma.fiscalDocumentOperation.findFirstOrThrow({
      where: { tenantId, salesOrderId, docType: 'receipt' },
    });
    expect(operation.status).toBe('outcome_unknown');
    await expect(
      service.createTaxDocument(
        tenantId,
        { orderId: salesOrderId, reason: 'paid' },
        actor,
        'u18-billing-receipt-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(createDocument).toHaveBeenCalledTimes(1);
  });

  it('converts an expired sending lease into an unknown outcome without resending', async () => {
    const operationId = randomUUID();
    await prisma.fiscalDocumentOperation.create({
      data: {
        id: operationId,
        tenantId,
        salesOrderId,
        docType: 'proforma',
        reason: 'proforma',
        actorUserId: actor.id,
        operationKeyHash: 'expired-lease-key',
        requestHash: 'expired-lease-request',
        status: 'sending',
        leaseUntil: new Date(Date.now() - 60_000),
      },
    });

    await expect(
      service.createTaxDocument(
        tenantId,
        { orderId: salesOrderId, reason: 'proforma' },
        actor,
        'u18-billing-expired-lease-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const operation = await prisma.fiscalDocumentOperation.findUniqueOrThrow({
      where: { id: operationId },
    });
    expect(operation.status).toBe('outcome_unknown');
    expect(operation.failureCode).toBe('LEASE_EXPIRED_WITH_UNKNOWN_PROVIDER_OUTCOME');
    expect(operation.leaseUntil).toBeNull();
    expect(createDocument).not.toHaveBeenCalled();
  });
});
