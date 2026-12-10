import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';
import { hashPassword } from '../auth/auth.seed';

const principal: PortalPrincipal = {
  portalUserId: '11111111-1111-4111-8111-111111111111',
  activeTenantId: '22222222-2222-4222-8222-222222222222',
  allTenantIds: ['22222222-2222-4222-8222-222222222222'],
  companyId: '33333333-3333-4333-8333-333333333333',
  companyName: 'Customer A',
  canPlaceOrders: true,
  name: 'Portal User',
  email: 'portal@example.test',
  lang: 'en',
};

function makeService(overrides: {
  prisma?: Record<string, unknown>;
  quotations?: Record<string, jest.Mock>;
} = {}) {
  const prisma = {
    connectionEnabled: true,
    $queryRaw: jest.fn().mockResolvedValue([]),
    finBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) },
    crmCompany: { findFirst: jest.fn().mockResolvedValue(null) },
    salesOrder: { findMany: jest.fn().mockResolvedValue([]) },
    logShipment: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    salesQuotation: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    ...overrides.prisma,
  };
  const quotations = {
    updateDocumentLegalStatus: jest.fn(),
    createSalesOrderFromPortal: jest.fn(),
    declineFromPortal: jest.fn(),
    requestDiscussionFromPortal: jest.fn(),
    ...overrides.quotations,
  };
  Object.assign(prisma, { $transaction: jest.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma)) });
  const tenantContext = {
    run: jest.fn((_tenantId: string, execute: () => unknown) => execute()),
  };
  const service = new PortalService(
    prisma as never,
    {} as never,
    quotations as never,
    {} as never,
    tenantContext as never,
    {} as never,
  );
  return { service, prisma, quotations, tenantContext };
}

describe('PortalService reference boundary', () => {
  it('advances the account epoch when a portal user changes their password', async () => {
    const portalUser = {
      id: principal.portalUserId,
      passwordHash: hashPassword('old-password'),
    };
    const { service, prisma } = makeService({
      prisma: {
        $queryRaw: jest.fn().mockResolvedValue([{ id: principal.portalUserId }]),
        portalUserTenant: { findUnique: jest.fn().mockResolvedValue({ status: 'active', portalUser: { authorizationEpoch: 0 } }) },
        portalUser: {
          findUniqueOrThrow: jest.fn().mockResolvedValue(portalUser),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      },
    });

    await service.changePassword(principal, 'old-password', 'New-password-fixture-123');

    expect((prisma.portalUser as { updateMany: jest.Mock }).updateMany).toHaveBeenCalledWith({
      where: { id: principal.portalUserId, passwordHash: portalUser.passwordHash },
      data: {
        passwordHash: expect.any(String),
        authorizationEpoch: { increment: 1 },
      },
    });
  });

  it('rejects a weak portal password change before reading the account', async () => {
    const findUniqueOrThrow = jest.fn();
    const { service } = makeService({
      prisma: { portalUser: { findUniqueOrThrow } },
    });

    await expect(
      service.changePassword(principal, 'old-password', 'short'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('reports a missing finance ledger as unavailable instead of a synthetic zero', async () => {
    const { service } = makeService();

    await expect(service.getMyBalance(principal)).resolves.toMatchObject({
      state: 'unavailable',
      reason: 'no_receivable_entries',
      source: 'finance_ledger',
      summary: {
        totalDebt: null,
        overdueDebt: null,
        currencyCode: null,
        currencyGroups: [],
      },
      entries: [],
      payments: [],
    });
  });

  it('projects receivables and settlement evidence from the finance ledger without combining currencies', async () => {
    const updatedAt = new Date('2026-07-15T05:00:00.000Z');
    const { service, prisma } = makeService();
    (prisma.finBalanceEntry as { findMany: jest.Mock }).findMany.mockResolvedValue([
      {
        id: 'balance-1',
        referenceType: 'sales_order',
        referenceNo: 'SO-2026-001',
        sourceSalesOrderId: '44444444-4444-4444-8444-444444444444',
        dueDate: '2026-07-01',
        originalAmount: new Prisma.Decimal('100.00'),
        settledAmount: new Prisma.Decimal('25.00'),
        openAmount: new Prisma.Decimal('75.00'),
        currencyCode: 'USD',
        status: 'open',
        updatedAt,
        events: [
          {
            id: 'event-1',
            eventType: 'settled',
            occurredAt: updatedAt,
            sourceType: 'bank_statement',
            sourceNo: 'PAY-1',
            sourceId: 'source-1',
            signedAmount: new Prisma.Decimal('-25.00'),
            currencyCode: 'USD',
            evidenceDocumentNo: 'BANK-1',
          },
        ],
      },
      {
        id: 'balance-2',
        referenceType: 'sales_order',
        referenceNo: 'SO-2026-002',
        sourceSalesOrderId: '55555555-5555-4555-8555-555555555555',
        dueDate: '2026-08-01',
        originalAmount: new Prisma.Decimal('50.00'),
        settledAmount: new Prisma.Decimal('0.00'),
        openAmount: new Prisma.Decimal('50.00'),
        currencyCode: 'EUR',
        status: 'open',
        updatedAt,
        events: [],
      },
    ]);

    const result = await service.getMyBalance(principal);

    expect(result).toMatchObject({
      state: 'available',
      summary: {
        aggregateState: 'unavailable',
        totalDebt: null,
        currencyCode: null,
        entryCount: 2,
      },
    });
    expect(result.summary.currencyGroups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ currencyCode: 'USD', totalDebt: '75.00' }),
        expect.objectContaining({ currencyCode: 'EUR', totalDebt: '50.00' }),
      ]),
    );
    expect(result.payments).toEqual([
      expect.objectContaining({
        reference: 'PAY-1',
        amount: '25.00',
        evidenceDocumentNo: 'BANK-1',
      }),
    ]);
  });

  it('returns only normalized shipment lines and immutable events for the scoped customer order', async () => {
    const updatedAt = new Date('2026-07-15T05:00:00.000Z');
    const occurredAt = new Date('2026-07-15T04:00:00.000Z');
    const { service, prisma } = makeService();
    (prisma.salesOrder as { findMany: jest.Mock }).findMany.mockResolvedValue([
      {
        id: '44444444-4444-4444-8444-444444444444',
        orderNo: 'SO-2026-001',
        tenantId: principal.activeTenantId,
        companyId: principal.companyId,
        participantsJson: null,
      },
    ]);
    (prisma.logShipment as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
      id: 'shipment-1',
      shipmentNo: 'SHP-1',
      status: 'in_transit',
      etaDate: '2026-07-20',
      trackingRef: 'TRACK-1',
      carrierName: 'Carrier',
      mode: 'air',
      fromLocation: 'TLV',
      toLocation: 'Haifa',
      linkedSalesOrderNo: 'SO-2026-001',
      sourceSalesOrderId: '44444444-4444-4444-8444-444444444444',
      updatedAt,
      lines: [
        {
          description: 'Drill',
          product: { internalCode: 'DR-1' },
          quantity: new Prisma.Decimal('2'),
          uom: 'pcs',
        },
      ],
      events: [
        {
          eventType: 'customer_dispatched',
          occurredAt,
          location: 'TLV',
          note: 'Loaded',
        },
      ],
    });

    await expect(service.getMyShipment('shipment-1', principal)).resolves.toMatchObject({
      dataState: 'available',
      source: 'shipment_ledger',
      canConfirmDelivery: false,
      linkedOrderId: '44444444-4444-4444-8444-444444444444',
      contents: [{ productName: 'Drill', sku: 'DR-1', quantity: 2, uom: 'pcs' }],
      events: [
        expect.objectContaining({
          label: 'customer_dispatched',
          occurredAt: occurredAt.toISOString(),
          note: 'Loaded',
        }),
      ],
    });
  });

  it.each([
    ['partial', [{ description: 'Drill', product: null, quantity: new Prisma.Decimal('2'), uom: 'pcs' }]],
    ['unavailable', []],
  ])('reports a shipment without saved evidence as %s', async (dataState, lines) => {
    const { service, prisma } = makeService();
    (prisma.logShipment as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
      id: 'shipment-1', shipmentNo: 'SHP-1', status: 'in_transit', linkedSalesOrderNo: 'SO-2026-001',
      sourceSalesOrderId: '44444444-4444-4444-8444-444444444444', updatedAt: new Date('2026-07-15T05:00:00.000Z'), lines, events: [],
    });
    (prisma.salesOrder as { findMany: jest.Mock }).findMany.mockResolvedValue([
      { id: '44444444-4444-4444-8444-444444444444', orderNo: 'SO-2026-001', tenantId: principal.activeTenantId, companyId: principal.companyId, participantsJson: null },
    ]);
    await expect(service.getMyShipment('shipment-1', principal)).resolves.toMatchObject({ dataState, events: [], contents: lines.length ? [expect.any(Object)] : [] });
  });

  it('fails the unsupported delivery mutation explicitly instead of bypassing the logistics ledger', async () => {
    const { service } = makeService();

    await expect(
      service.confirmDelivery('shipment-1', '', principal),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('runs portal quotation acceptance in the active tenant context and propagates conversion failure', async () => {
    const { service, prisma, quotations, tenantContext } = makeService({
      quotations: {
        updateDocumentLegalStatus: jest.fn().mockResolvedValue({}),
        createSalesOrderFromPortal: jest
          .fn()
          .mockRejectedValue(new Error('conversion failed')),
      },
    });
    (prisma.salesQuotation as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
      id: 'quotation-1',
      status: 'sent',
      requesterCompanyId: principal.companyId,
      currentRevisionNo: 1,
      revisionsJson: [{ revisionId: 'r1', revisionNo: 1, status: 'sent', sentAt: '2026-01-01', currencyCode: 'USD', totalAmount: '100', validUntil: '2099-12-31', lines: [] }],
      validUntil: '2026-12-31',
    });

    await expect(
      service.acceptQuotation('quotation-1', principal),
    ).rejects.toThrow('conversion failed');
    expect(tenantContext.run).toHaveBeenCalledWith(
      principal.activeTenantId,
      expect.any(Function),
    );
    expect(quotations.updateDocumentLegalStatus).not.toHaveBeenCalled();
    expect(quotations.createSalesOrderFromPortal).toHaveBeenCalledWith(
      'quotation-1',
      expect.objectContaining({
        tenantId: principal.activeTenantId,
        login: principal.email,
      }),
      expect.objectContaining({ companyId: principal.companyId, revisionId: 'r1', revisionNo: 1, revisionSnapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/) }),
    );
  });

  it('never hands the customer the cost or margin stored on a revision line', async () => {
    const { service, prisma } = makeService();
    (prisma.salesQuotation as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
      id: 'quotation-1',
      quotationNo: 'QT-001',
      requesterCompanyId: principal.companyId,
      status: 'sent',
      currencyCode: 'USD',
      totalAmount: 'USD 100.00',
      validUntil: '2026-12-31',
      responsibleUserName: 'Operator',
      customerMessage: null,
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      currentRevisionNo: 1,
      revisionsJson: [{
        revisionId: 'r1', status: 'sent', sentAt: '2026-01-01', currencyCode: 'USD', totalAmount: 'USD 100.00', validUntil: '2026-12-31',
        revisionNo: 1,
        lines: [{
          requestedText: 'Widget A', quantity: 1, uom: 'pcs', unitPrice: 'USD 100.00', lineTotal: 'USD 100.00',
          costPrice: 'USD 37.00', costBaseline: 'USD 37.00', marginPct: 63, marginBand: 'healthy',
        }],
      }],
    });

    const result = await service.getMyQuotation('quotation-1', principal);

    expect(result?.lines).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/costPrice|costBaseline|marginPct|marginBand|37\.00/);
  });

  it('shows excluded RFQ demand to the customer without adding it to payable lines', async () => {
    const { service, prisma } = makeService();
    (prisma.salesQuotation as { findFirst: jest.Mock }).findFirst.mockResolvedValue({
      id: 'quotation-1',
      quotationNo: 'QT-001',
      requesterCompanyId: principal.companyId,
      status: 'sent',
      currencyCode: 'USD',
      totalAmount: 'USD 100.00',
      validUntil: '2026-12-31',
      responsibleUserName: 'Operator',
      customerMessage: null,
      createdAt: new Date('2026-08-01T00:00:00.000Z'),
      currentRevisionNo: 1,
      revisionsJson: [{
        revisionId: 'r1', status: 'sent', sentAt: '2026-01-01', currencyCode: 'USD', totalAmount: 'USD 100.00', validUntil: '2026-12-31',
        revisionNo: 1,
        lines: [{ requestedText: 'Widget A', quantity: 1, uom: 'pcs', unitPrice: 'USD 100.00', lineTotal: 'USD 100.00' }],
        notOfferedLines: [{ rfqLineId: 'rfq-line-2', requestedText: 'Widget B', reason: 'Unavailable' }],
      }],
    });

    const result = await service.getMyQuotation('quotation-1', principal);

    expect(result?.lines).toHaveLength(1);
    expect(result?.notOfferedLines).toEqual([
      { requestedText: 'Widget B', reason: 'Unavailable' },
    ]);
    expect(result?.totalAmount).toBe('USD 100.00');
  });
});

describe('FEAT-106 customer projections and artifacts', () => {
  it('requires exact RFQ ownership and exposes only selected customer fields', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'rfq', lines: [{ quantity: new Prisma.Decimal(2) }] });
    const { service } = makeService({ prisma: { salesRfq: { findFirst } } });
    expect((await service.getMyRfq('rfq', principal)).lines[0]?.quantity).toBe('2');
    expect(findFirst.mock.calls[0][0].where).toEqual({
      id: 'rfq', tenantId: principal.activeTenantId, requesterCompanyId: principal.companyId,
      portalRequesterBindingJson: { equals: Prisma.DbNull },
    });
    expect(findFirst.mock.calls[0][0].select).not.toHaveProperty('notes');
    findFirst.mockResolvedValue(null);
    await expect(service.getMyRfq('foreign', principal)).rejects.toMatchObject({ status: 404 });
  });
  it('scopes Trials and excludes financial and internal fields from selection', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const { service } = makeService({ prisma: { trialCase: { findMany } } });
    await expect(service.getMyTrials(principal)).resolves.toEqual({ items: [] });
    expect(findMany.mock.calls[0][0].where).toEqual({ tenantId: principal.activeTenantId, clientCompanyId: principal.companyId });
    expect(findMany.mock.calls[0][0].select.items.select).toEqual({ id: true, productName: true, quantity: true, uomCode: true });
  });
  it('resolves the current active human manager and does not invent contact data', async () => {
    const findFirst = jest.fn().mockResolvedValue({ displayName: 'Manager', email: 'manager@example.test' });
    const { service } = makeService({ prisma: { crmCompany: { findFirst: jest.fn().mockResolvedValue({ managerUserId: 'manager' }) }, authUser: { findFirst } } });
    await expect(service.getAccountManager(principal)).resolves.toEqual({ state: 'available', name: 'Manager', email: 'manager@example.test', phone: null });
    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'manager', tenantId: principal.activeTenantId, isActive: true, principalType: 'human' });
    findFirst.mockResolvedValue(null);
    expect((await service.getAccountManager(principal)).state).toBe('unavailable');
  });
  it('downloads owned released PDF bytes, rejects corruption and never reads foreign bytes', async () => {
    const bytes = Buffer.from('%PDF-1.4\nsynthetic\n%%EOF');
    const findFirst = jest.fn().mockResolvedValueOnce({ entityType: 'sales_order', entityId: 'order' }).mockResolvedValueOnce({ pdfContent: bytes, artifactSize: bytes.length, artifactSha256: null });
    const owned = jest.fn().mockResolvedValue({ id: 'order' });
    const { service } = makeService({ prisma: { docGeneratedDocument: { findFirst }, salesOrder: { findFirst: owned } } });
    await expect(service.getMyDocumentArtifact('generated_document', 'doc', principal)).resolves.toEqual(bytes);
    expect(owned.mock.calls[0][0].where.companyId).toBe(principal.companyId);
    findFirst.mockResolvedValueOnce({ entityType: 'sales_order', entityId: 'foreign' });
    owned.mockResolvedValue(null);
    await expect(service.getMyDocumentArtifact('generated_document', 'foreign', principal)).rejects.toMatchObject({ status: 404 });
    expect(findFirst).toHaveBeenCalledTimes(3);
    owned.mockResolvedValue({ id: 'order' });
    findFirst.mockResolvedValueOnce({ entityType: 'sales_order', entityId: 'order' }).mockResolvedValueOnce({ pdfContent: Buffer.from('<html>error</html>'), artifactSize: null, artifactSha256: null });
    await expect(service.getMyDocumentArtifact('generated_document', 'bad', principal)).rejects.toMatchObject({ status: 400 });
  });
  it('returns explicit unavailable for authorized provider metadata without fetching a URL', async () => {
    const { service } = makeService({ prisma: { fiscalDocument: { findFirst: jest.fn().mockResolvedValue({ id: 'fiscal' }) } } });
    await expect(service.getMyDocumentArtifact('fiscal_document', 'fiscal', principal)).rejects.toMatchObject({ response: { code: 'PORTAL_PROVIDER_ARTIFACT_UNAVAILABLE' } });
    await expect(service.getMyDocumentArtifact('other', 'fiscal', principal)).rejects.toMatchObject({ status: 400 });
  });
});

it('rejects direct Telegram settings injection before membership writes', async () => {
  const updateMany = jest.fn();
  const { service } = makeService({ prisma: { portalUserTenant: { updateMany } } });
  await expect(service.updateSettings(principal, { telegramChatId: 'arbitrary' })).rejects.toMatchObject({ status: 400 });
  expect(updateMany).not.toHaveBeenCalled();
});
