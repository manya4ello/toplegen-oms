import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { AuditService } from '../users/audit.service';
import { VatService } from '../vat/vat.service';
import { FinanceSnapshotService } from './finance-snapshot.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U18_FINANCE_STATE_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('VAT recovery and liquidity PostgreSQL contract', () => {
  const tenantId = `u18-finance-state-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u18-finance-state@example.test',
    displayName: 'U18 Finance State',
    roles: ['finance'],
    permissions: ['balances.read', 'balances.write', 'dashboard.read'],
  };
  const companyId = randomUUID();
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  let prisma: PrismaService;
  let vatService: VatService;
  let liquidityService: FinanceSnapshotService;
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
    const currencies = {
      getRateEvidenceForDate: jest.fn(
        async (from: string, to: string, date: string) => {
          if (from === to) return { rate: '1', rateDate: date, source: 'identity' };
          if (from === 'USD' && to === 'ILS') {
            return { rate: '3.6', rateDate: date, source: 'u18_fixture' };
          }
          return null;
        },
      ),
    };
    vatService = new VatService(prisma, tenantContext as never, audit);
    liquidityService = new FinanceSnapshotService(
      prisma,
      tenantContext as never,
      currencies as never,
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
        legalName: 'Disposable U18 Finance State Ltd',
        displayName: 'Disposable U18 Finance State',
      },
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.finVatRecovery.deleteMany({ where: { tenantId } });
      await prisma.finLiquiditySnapshot.deleteMany({ where: { tenantId } });
      await prisma.fiscalDocument.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrder.deleteMany({ where: { tenantId } });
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

  async function vatPurchaseOrderFixture() {
    const purchaseOrderId = randomUUID();
    const fiscalDocumentId = randomUUID();
    await prisma.procPurchaseOrder.create({
      data: {
        id: purchaseOrderId,
        tenantId,
        poNo: `PO-VAT-${purchaseOrderId}`,
        origin: 'external_document',
        status: 'confirmed_by_supplier',
        supplierCompanyId: companyId,
        supplierCompanyName: 'Disposable U18 Finance State',
        supplierConfirmedAt: new Date(),
        responsibleUser: actor.displayName,
        linkedOrderNo: '',
        totalAmount: 'USD 118.00',
        etaDate: '2099-12-01',
        paymentTerms: 'Net 30',
        incoterm: 'FCA',
        nextAction: 'Await delivery',
        linesJson: [],
        linkedSalesOrderJson: Prisma.JsonNull,
        sourceOfferJson: Prisma.JsonNull,
        linkedShipmentsJson: [],
        timelineJson: [],
      },
    });
    await prisma.fiscalDocument.create({
      data: {
        id: fiscalDocumentId,
        tenantId,
        provider: 'u18-tax-provider',
        externalId: `vat-${fiscalDocumentId}`,
        docType: 'supplier_tax_invoice',
        docNo: `VAT-U18-${fiscalDocumentId}`,
        companyId,
        companyName: 'Disposable U18 Finance State',
        currencyCode: 'USD',
        totalAmount: 118,
        vatAmount: 18,
        issuedAt: new Date(),
        rawJson: { testFixture: true },
      },
    });
    return { purchaseOrderId, fiscalDocumentId };
  }

  it.each(['explicit', 'inherited'] as const)(
    'rejects a cancelled purchase order on a %s VAT recovery link',
    async (link) => {
      const { purchaseOrderId, fiscalDocumentId } = await vatPurchaseOrderFixture();
      const where = { sourceFiscalDocumentId: fiscalDocumentId };
      const recovery = link === 'inherited'
        ? await vatService.upsertRecovery({ ...where, sourcePurchaseOrderId: purchaseOrderId, status: 'claimable' }, actor)
        : null;
      await prisma.procPurchaseOrder.update({
        where: { id: purchaseOrderId }, data: { status: 'cancelled' },
      });
      const before = await prisma.finVatRecovery.findUnique({ where });
      const auditWhere = { tenantId, action: 'vat_recovery.updated' };
      const auditCount = await prisma.authAuditEvent.count({ where: auditWhere });

      await expect(vatService.upsertRecovery({
        ...where,
        status: 'submitted',
        ...(recovery ? { expectedRevision: recovery.revision } : { sourcePurchaseOrderId: purchaseOrderId }),
      }, actor)).rejects.toThrow('Purchase order is cancelled');

      expect(await prisma.finVatRecovery.findUnique({ where })).toEqual(before);
      expect(await prisma.authAuditEvent.count({ where: auditWhere })).toBe(auditCount);
    },
  );

  it('rejects a VAT recovery when the purchase order is cancelled during its PostgreSQL lock wait', async () => {
    const { purchaseOrderId, fiscalDocumentId } = await vatPurchaseOrderFixture();
    let markLocked!: (pid: number) => void;
    let release!: () => void;
    const locked = new Promise<number>((resolve) => { markLocked = resolve; });
    const readyToCancel = new Promise<void>((resolve) => { release = resolve; });
    const cancellation = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, purchaseOrderId)}))`;
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      markLocked(backend!.pid);
      await readyToCancel;
      await tx.procPurchaseOrder.update({
        where: { id: purchaseOrderId }, data: { status: 'cancelled' },
      });
    }, { timeout: 15_000 });
    const blockerPid = await Promise.race([
      locked,
      cancellation.then(() => { throw new Error('Cancellation committed before acquiring its lock'); }),
    ]);
    let completed = false;
    const recovery = vatService.upsertRecovery({
      sourceFiscalDocumentId: fiscalDocumentId,
      sourcePurchaseOrderId: purchaseOrderId.toUpperCase(),
      status: 'claimable',
    }, actor).then(
      () => { completed = true; return null; },
      (error: unknown) => { completed = true; return error; },
    );

    let observedWait = false;
    try {
      for (let attempt = 0; attempt < 100 && !completed; attempt += 1) {
        const [state] = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
              AND wait_event = 'advisory' AND ${blockerPid} = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `;
        if (state?.waiting) {
          observedWait = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      release();
      await cancellation;
    }

    expect(observedWait).toBe(true);
    expect(await recovery).toMatchObject({ message: 'Purchase order is cancelled' });
    expect(await prisma.finVatRecovery.findUnique({ where: { sourceFiscalDocumentId: fiscalDocumentId } })).toBeNull();
  });

  it('preserves VAT amount, source, stage and freshness', async () => {
    const fiscalDocumentId = randomUUID();
    await prisma.fiscalDocument.create({
      data: {
        id: fiscalDocumentId,
        tenantId,
        provider: 'u18-tax-provider',
        externalId: `vat-${fiscalDocumentId}`,
        docType: 'supplier_tax_invoice',
        docNo: `VAT-U18-${fiscalDocumentId}`,
        companyId,
        companyName: 'Disposable U18 Finance State',
        currencyCode: 'USD',
        totalAmount: 118,
        vatAmount: 18,
        issuedAt: new Date(),
        rawJson: { testFixture: true },
      },
    });
    const claimable = await vatService.upsertRecovery(
      {
        sourceFiscalDocumentId: fiscalDocumentId,
        status: 'claimable',
        sourceFreshAt: new Date().toISOString(),
        evidence: { importBatch: 'u18-vat-batch' },
      },
      actor,
    );
    expect(claimable.vatAmount).toBe('18.00');
    expect(claimable.currencyCode).toBe('USD');
    expect(claimable.source).toBe('u18-tax-provider');
    expect(claimable.status).toBe('claimable');
    expect(claimable.freshness.at).toBeTruthy();

    const submitted = await vatService.upsertRecovery(
      {
        sourceFiscalDocumentId: fiscalDocumentId,
        status: 'submitted',
        expectedRevision: claimable.revision,
      },
      actor,
    );
    expect(submitted.revision).toBe(claimable.revision + 1);
    expect(submitted.submittedAt).toBeTruthy();
    expect(submitted.sourceFreshAt).toBe(claimable.sourceFreshAt);
    expect(submitted.evidence).toEqual(
      expect.objectContaining({ importBatch: 'u18-vat-batch' }),
    );

    await expect(
      vatService.upsertRecovery(
        {
          sourceFiscalDocumentId: fiscalDocumentId,
          status: 'confirmed',
        },
        actor,
      ),
    ).rejects.toThrow('expectedRevision is required');
  });

  it('rejects customer fiscal documents as recoverable input VAT', async () => {
    const fiscalDocumentId = randomUUID();
    await prisma.fiscalDocument.create({
      data: {
        id: fiscalDocumentId,
        tenantId,
        provider: 'u18-tax-provider',
        externalId: `customer-vat-${fiscalDocumentId}`,
        docType: 'supplier_tax_invoice',
        docNo: `CUSTOMER-VAT-U18-${fiscalDocumentId}`,
        entityType: 'sales_order',
        entityId: randomUUID(),
        companyId,
        companyName: 'Disposable U18 Finance State',
        currencyCode: 'USD',
        totalAmount: 118,
        vatAmount: 18,
        issuedAt: new Date(),
        rawJson: { testFixture: true },
      },
    });

    await expect(
      vatService.upsertRecovery(
        {
          sourceFiscalDocumentId: fiscalDocumentId,
          status: 'claimable',
        },
        actor,
      ),
    ).rejects.toThrow('supplier fiscal document');
  });

  it('represents unavailable VAT as null rather than zero', async () => {
    const fiscalDocumentId = randomUUID();
    await prisma.fiscalDocument.create({
      data: {
        id: fiscalDocumentId,
        tenantId,
        provider: 'u18-tax-provider',
        externalId: `vat-unavailable-${fiscalDocumentId}`,
        docType: 'supplier_tax_invoice',
        docNo: `VAT-UNAVAILABLE-U18-${fiscalDocumentId}`,
        companyId,
        companyName: 'Disposable U18 Finance State',
        currencyCode: 'TRY',
        totalAmount: 100,
        vatAmount: null,
        issuedAt: new Date(),
        rawJson: { testFixture: true },
      },
    });
    const unavailable = await vatService.upsertRecovery(
      {
        sourceFiscalDocumentId: fiscalDocumentId,
        status: 'unavailable',
        unavailableReason: 'Provider did not return a VAT breakdown',
      },
      actor,
    );
    expect(unavailable.vatAmount).toBeNull();
    expect(unavailable.unavailableReason).toContain('Provider');
  });

  it('deduplicates liquidity snapshots and keeps missing base FX null', async () => {
    const capturedAt = new Date().toISOString();
    const request = {
      sourceSnapshotKey: `bank-export-${randomUUID()}`,
      accountKey: 'bank-usd-main',
      accountName: 'Main USD account',
      accountType: 'bank' as const,
      currencyCode: 'USD',
      status: 'available' as const,
      balanceAmount: '1000.00',
      source: 'bank_csv',
      capturedAt,
      sourceFreshAt: capturedAt,
    };
    const [left, right] = await Promise.all([
      liquidityService.recordLiquiditySnapshot(
        request,
        actor,
        'liquidity-u18-same-key',
      ),
      liquidityService.recordLiquiditySnapshot(
        request,
        actor,
        'liquidity-u18-same-key',
      ),
    ]);
    expect(left.id).toBe(right.id);
    expect(left.baseAmount).toBe('3600.00');
    expect(
      await prisma.finLiquiditySnapshot.count({
        where: { tenantId, sourceSnapshotKey: request.sourceSnapshotKey },
      }),
    ).toBe(1);

    await liquidityService.recordLiquiditySnapshot(
      {
        sourceSnapshotKey: `cash-export-${randomUUID()}`,
        accountKey: 'cash-try',
        accountName: 'TRY cash',
        accountType: 'cash',
        currencyCode: 'TRY',
        status: 'available',
        balanceAmount: '500.00',
        source: 'cash_count',
        capturedAt,
      },
      actor,
      'liquidity-u18-missing-fx',
    );
    const picture = await liquidityService.getLiquidityPicture();
    expect(picture.state).toBe('partial');
    expect(picture.totalBaseAmount).toBeNull();
    expect(
      picture.accounts.find((account) => account.accountKey === 'cash-try')
        ?.baseAmount,
    ).toBeNull();
  });
});
