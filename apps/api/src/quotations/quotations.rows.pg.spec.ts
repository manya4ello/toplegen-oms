import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { QuotationsController } from './quotations.controller';
import { QuotationsService } from './quotations.service';
import type {
  QuotationRevision,
  QuotationWorkspace,
  UpdateQuotationRowsCommand,
} from './quotations.types';

jest.setTimeout(120_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('quotation layout rows PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const raceQuotationId = randomUUID();
  const replayQuotationId = randomUUID();
  const catalogQuotationId = randomUUID();
  const foreignProductId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'quotation.rows.pg@example.test',
    displayName: 'Quotation Rows PG',
    roles: ['sales_manager'],
    permissions: ['quotation.read', 'quotation.manage', 'pricing.view_sensitive'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let service: QuotationsService;
  let controller: QuotationsController;
  let connected = false;

  function revision(quotationId: string): QuotationRevision {
    const lineId = `${quotationId}-line-1`;
    return {
      revisionId: `${quotationId}-r1`,
      revisionNo: 1,
      status: 'draft',
      createdAt: '2026-07-14T08:00:00.000Z',
      sentAt: null,
      currencyCode: 'USD',
      exchangeRateAtQuote: '1.000000',
      validUntil: '2099-12-31T23:59:59.000Z',
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      subtotal: 'USD 100.00',
      totalAmount: 'USD 100.00',
      lines: [
        {
          id: lineId,
          requestedText: 'Existing PG product',
          productName: 'Existing PG product',
          quantity: 1,
          uom: 'pcs',
          costPrice: 'USD 80.00',
          unitPrice: 'USD 100.00',
          lineTotal: 'USD 100.00',
          marginBand: 'healthy',
          marginPct: 20,
          pricingBasisSource: 'server_estimate',
        },
      ],
      layoutRows: [{ type: 'product', lineId }],
    };
  }

  async function insertQuotation(id: string): Promise<void> {
    const currentRevision = revision(id);
    await prisma.salesQuotation.create({
      data: {
        id,
        tenantId,
        quotationNo: `QT-ROWS-PG-${id}`,
        status: 'draft',
        currentRevisionNo: 1,
        requesterCompanyName: 'Disposable PG Customer',
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: currentRevision.totalAmount,
        validUntil: currentRevision.validUntil,
        approvalRequired: false,
        approvalState: 'not required',
        revisionsJson: [currentRevision],
        timelineJson: [],
      },
    });
  }

  function rowsCommand(
    workspace: QuotationWorkspace,
    text: string,
    productId?: string,
  ): UpdateQuotationRowsCommand {
    const current = workspace.currentRevision;
    return {
      revisionId: current.revisionId,
      revisionNo: current.revisionNo,
      baseSnapshotHash: workspace.currentRevisionSnapshotHash,
      rows: [
        { type: 'section', text },
        {
          type: 'product',
          lineId: current.lines[0].id,
          ...(productId ? { productId } : {}),
          requestedText: current.lines[0].requestedText,
          quantity: current.lines[0].quantity,
          uom: current.lines[0].uom,
        },
      ],
    };
  }

  function errorStatus(error: unknown): number | undefined {
    return (error as { getStatus?: () => number })?.getStatus?.();
  }

  function errorCode(error: unknown): string | undefined {
    const response = (error as { getResponse?: () => unknown })?.getResponse?.();
    return typeof response === 'object' && response !== null && 'code' in response
      ? String((response as { code: unknown }).code)
      : undefined;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;

    await prisma.tenant.createMany({
      data: [
        {
          id: tenantId,
          name: 'Quotation Rows PG',
          slug: `quotation-rows-pg-${randomUUID()}`,
          trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
          isTestTenant: true,
        },
        {
          id: foreignTenantId,
          name: 'Quotation Rows Foreign PG',
          slug: `quotation-rows-foreign-pg-${randomUUID()}`,
          trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
          isTestTenant: true,
        },
      ],
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.catalogProduct.create({
      data: {
        id: foreignProductId,
        tenantId: foreignTenantId,
        defaultName: 'Foreign tenant product',
        baseUomCode: 'pcs',
        costPrice: 50,
        costCurrencyCode: 'USD',
        lifecycleStatus: 'active',
        isActive: true,
      },
    });
    await insertQuotation(raceQuotationId);
    await insertQuotation(replayQuotationId);
    await insertQuotation(catalogQuotationId);

    service = new QuotationsService(
      { registerQuotation: jest.fn() } as never,
      prisma,
      { getQuotationWorkspace: jest.fn() } as never,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      {
        getMinimumMarginPct: () => 10,
        getPricingForLine: jest.fn().mockResolvedValue({
          costPrice: 80,
          sellingPrice: 100,
          markupPct: 25,
          marginPct: 20,
          belowMinMargin: false,
          appliedRule: null,
        }),
      } as never,
      { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never,
      tenantContext as never,
      {
        createHandoff: jest.fn(),
        cancelPendingForEntity: jest.fn(),
      } as never,
      {
        convertCross: jest.fn().mockResolvedValue(50),
        getRateForDate: jest.fn().mockResolvedValue('1.000000'),
      } as never,
    );
    controller = new QuotationsController(
      service,
      new IdempotencyService(prisma),
      {} as never,
    );
  });

  afterAll(async () => {
    if (connected) {
      await prisma.apiIdempotencyKey.deleteMany({ where: { tenantId } });
      await prisma.salesQuotation.deleteMany({ where: { tenantId } });
      await prisma.catalogProduct.deleteMany({
        where: { id: foreignProductId },
      });
      await prisma.authUser.deleteMany({ where: { id: actor.id } });
      await prisma.tenant.deleteMany({
        where: { id: { in: [tenantId, foreignTenantId] } },
      });
      await prisma.$disconnect();
      connected = false;
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('serializes different keys on the same base revision to one commit and one stale 409', async () => {
    const workspace = await service.getQuotationWorkspace(raceQuotationId, actor);
    const commandA = rowsCommand(workspace, 'Equipment A');
    const commandB = rowsCommand(workspace, 'Equipment B');

    const results = await Promise.allSettled([
      controller.updateRevisionRows(
        raceQuotationId,
        commandA,
        actor,
        'rows-race-a',
      ),
      controller.updateRevisionRows(
        raceQuotationId,
        commandB,
        actor,
        'rows-race-b',
      ),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(errorStatus(rejected?.reason)).toBe(409);
    expect(errorCode(rejected?.reason)).toBe('STALE_QUOTATION_REVISION');

    const durable = await prisma.salesQuotation.findFirstOrThrow({
      where: { id: raceQuotationId, tenantId },
    });
    const durableRevision = (
      durable.revisionsJson as unknown as QuotationRevision[]
    )[0];
    expect(durableRevision.layoutRows).toHaveLength(2);
    const durableSection = durableRevision.layoutRows?.[0];
    expect(durableSection?.type).toBe('section');
    if (durableSection?.type !== 'section') {
      throw new Error('Expected the durable first row to be a section');
    }
    expect(durableSection.text).toMatch(/^Equipment [AB]$/);
  });

  it('durably replays the same key with the identical server structural id', async () => {
    const workspace = await service.getQuotationWorkspace(replayQuotationId, actor);
    const command = rowsCommand(workspace, 'Replay equipment');

    const first = await controller.updateRevisionRows(
      replayQuotationId,
      command,
      actor,
      'rows-replay',
    );
    const replayed = await controller.updateRevisionRows(
      replayQuotationId,
      command,
      actor,
      'rows-replay',
    );
    const firstSection = first.currentRevision.layoutRows?.[0];
    const replayedSection = replayed.currentRevision.layoutRows?.[0];

    expect(firstSection).toMatchObject({
      type: 'section',
      text: 'Replay equipment',
    });
    expect(replayedSection).toEqual(firstSection);
    expect(await prisma.apiIdempotencyKey.count({
      where: { tenantId, userId: actor.id },
    })).toBe(2);
  });

  it('rejects a product owned by another tenant without mutating the revision', async () => {
    const workspace = await service.getQuotationWorkspace(catalogQuotationId, actor);
    const command = rowsCommand(
      workspace,
      'Foreign product attempt',
      foreignProductId,
    );

    await expect(
      controller.updateRevisionRows(
        catalogQuotationId,
        command,
        actor,
        'rows-foreign-product',
      ),
    ).rejects.toMatchObject({ status: 422 });

    const after = await service.getQuotationWorkspace(catalogQuotationId, actor);
    expect(after.currentRevisionSnapshotHash).toBe(
      workspace.currentRevisionSnapshotHash,
    );
    expect(after.currentRevision.layoutRows).toEqual(
      workspace.currentRevision.layoutRows,
    );
  });
});
