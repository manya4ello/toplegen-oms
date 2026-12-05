import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { VatService } from './vat.service';

/**
 * VAT recovery: listing, upsert validation, what is persisted, optimistic
 * revision, serializable retry and audit hand-off.
 */

const NOW = new Date('2026-05-10T12:00:00.000Z');
const TENANT = 'tenant-1';
const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const PO_ID = '33333333-3333-4333-8333-333333333333';
const actor = { id: ACTOR_ID, tenantId: TENANT, login: 'accountant' } as never;

function freezeClock(now = NOW) {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval',
      'setTimeout', 'clearTimeout', 'queueMicrotask', 'performance', 'hrtime',
    ],
  });
}

const dec = (s: string | null) => (s === null ? null : { toFixed: (n: number) => Number(s).toFixed(n) });

function fiscalDoc(over: Record<string, unknown> = {}) {
  return {
    id: DOC_ID,
    docNo: 'INV-7',
    docType: 'supplier_invoice',
    entityType: 'supplier_invoice',
    companyId: 'company-1',
    companyName: 'ACME',
    currencyCode: 'EUR',
    vatAmount: dec('12.5'),
    provider: 'diadoc',
    issuedAt: new Date('2026-05-01T00:00:00.000Z'),
    ...over,
  };
}

function recoveryRow(over: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    sourceFiscalDocumentId: DOC_ID,
    sourcePurchaseOrderId: null,
    companyId: 'company-1',
    status: 'calculated',
    currencyCode: 'EUR',
    vatAmount: dec('12.5'),
    source: 'diadoc',
    sourceReference: 'INV-7',
    sourceFreshAt: new Date('2026-05-10T11:00:00.000Z'),
    unavailableReason: null,
    submittedAt: null,
    confirmedAt: null,
    expectedAt: null,
    receivedAt: null,
    revision: 1,
    evidenceJson: { a: 1 },
    updatedAt: new Date('2026-05-10T10:00:00.000Z'),
    sourceFiscalDocument: { docNo: 'INV-7', docType: 'supplier_invoice', issuedAt: new Date('2026-05-01T00:00:00.000Z') },
    sourcePurchaseOrder: null,
    ...over,
  };
}

function makeEnv(opts: { audit?: boolean } = {}) {
  const tx = {
    $executeRaw: jest.fn(async (_s?: unknown) => 1),
    $queryRaw: jest.fn(async (_s?: unknown): Promise<Array<{ status: string }>> => [{ status: 'confirmed' }]),
    fiscalDocument: { findFirst: jest.fn(async (_a?: unknown): Promise<any> => fiscalDoc()) },
    finVatRecovery: {
      findUnique: jest.fn(async (_a?: unknown): Promise<any> => null),
      update: jest.fn(async (a: any): Promise<any> => recoveryRow({ ...a.data, revision: 2, vatAmount: a.data.vatAmount, id: a.where.id })),
      create: jest.fn(async (a: any): Promise<any> => recoveryRow({ ...a.data })),
    },
  };
  const prisma = {
    connectionEnabled: true,
    finVatRecovery: { findMany: jest.fn(async (_a?: unknown): Promise<any[]> => []) },
    fiscalDocument: { findMany: jest.fn(async (_a?: unknown): Promise<any[]> => []) },
    $transaction: jest.fn(async (fn: (t: unknown) => unknown, _o?: unknown) => fn(tx)),
  };
  const audit = opts.audit === false ? undefined : {
    recordEventDurably: jest.fn(async (_e?: unknown, _id?: unknown, _tx?: unknown): Promise<any> => ({ eventId: 'audit-1' })),
    rememberEvent: jest.fn(),
  };
  const service = new VatService(prisma as never, { getTenantId: () => TENANT } as never, audit as never);
  return { tx, prisma, audit, service };
}

const input = (over: Record<string, unknown> = {}) => ({
  sourceFiscalDocumentId: DOC_ID,
  status: 'calculated' as const,
  ...over,
}) as never;

afterEach(() => jest.useRealTimers());

describe('VatService.listRecoveries', () => {
  it('queries only this tenant, newest first, and a bounded list of unused supplier documents', async () => {
    const { prisma, service } = makeEnv();
    await service.listRecoveries();
    expect(prisma.finVatRecovery.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT },
      include: {
        sourceFiscalDocument: { select: { docNo: true, docType: true, issuedAt: true } },
        sourcePurchaseOrder: { select: { poNo: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    expect(prisma.fiscalDocument.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT,
        vatAmount: { not: null },
        vatRecovery: { is: null },
        OR: [
          { entityType: 'supplier_invoice' },
          { entityType: null, docType: { startsWith: 'supplier_' } },
        ],
      },
      select: {
        id: true, docNo: true, docType: true, companyName: true, currencyCode: true,
        vatAmount: true, provider: true, issuedAt: true,
      },
      orderBy: { issuedAt: 'desc' },
      take: 100,
    });
  });

  it('formats available sources: vat amount with 2 decimals (or null), ISO issue date', async () => {
    freezeClock();
    const { prisma, service } = makeEnv();
    prisma.fiscalDocument.findMany.mockResolvedValue([
      fiscalDoc({ vatAmount: dec('12.5') }),
      fiscalDoc({ id: 'd2', vatAmount: null, docNo: 'INV-8' }),
    ]);
    const out = await service.listRecoveries();
    expect(out.generatedAt).toBe(NOW.toISOString());
    expect(out.items).toEqual([]);
    expect(out.availableSources).toEqual([
      {
        id: DOC_ID, docNo: 'INV-7', docType: 'supplier_invoice', companyName: 'ACME',
        currencyCode: 'EUR', vatAmount: '12.50', provider: 'diadoc', issuedAt: '2026-05-01T00:00:00.000Z',
      },
      {
        id: 'd2', docNo: 'INV-8', docType: 'supplier_invoice', companyName: 'ACME',
        currencyCode: 'EUR', vatAmount: null, provider: 'diadoc', issuedAt: '2026-05-01T00:00:00.000Z',
      },
    ]);
  });

  it('maps a recovery row to the API shape with ISO dates and 2-decimal vat', async () => {
    freezeClock();
    const { prisma, service } = makeEnv();
    prisma.finVatRecovery.findMany.mockResolvedValue([
      recoveryRow({
        status: 'received',
        sourcePurchaseOrderId: PO_ID,
        sourcePurchaseOrder: { poNo: 'PO-9' },
        submittedAt: new Date('2026-05-02T00:00:00.000Z'),
        confirmedAt: new Date('2026-05-03T00:00:00.000Z'),
        expectedAt: new Date('2026-05-04T00:00:00.000Z'),
        receivedAt: new Date('2026-05-05T00:00:00.000Z'),
        unavailableReason: 'n/a',
        revision: 4,
      }),
    ]);
    const { items } = await service.listRecoveries();
    expect(items).toEqual([
      {
        id: 'rec-1',
        sourceFiscalDocumentId: DOC_ID,
        sourceFiscalDocumentNo: 'INV-7',
        sourceFiscalDocumentType: 'supplier_invoice',
        sourcePurchaseOrderId: PO_ID,
        sourcePurchaseOrderNo: 'PO-9',
        companyId: 'company-1',
        status: 'received',
        currencyCode: 'EUR',
        vatAmount: '12.50',
        source: 'diadoc',
        sourceReference: 'INV-7',
        sourceFreshAt: '2026-05-10T11:00:00.000Z',
        freshness: { at: '2026-05-10T11:00:00.000Z', ageSeconds: 3600, stale: false },
        unavailableReason: 'n/a',
        submittedAt: '2026-05-02T00:00:00.000Z',
        confirmedAt: '2026-05-03T00:00:00.000Z',
        expectedAt: '2026-05-04T00:00:00.000Z',
        receivedAt: '2026-05-05T00:00:00.000Z',
        revision: 4,
        evidence: { a: 1 },
        updatedAt: '2026-05-10T10:00:00.000Z',
      },
    ]);
  });

  it('missing optional parts become null / fall back to the stored reference', async () => {
    freezeClock();
    const { prisma, service } = makeEnv();
    prisma.finVatRecovery.findMany.mockResolvedValue([
      recoveryRow({
        sourceFiscalDocument: null,
        sourceReference: 'REF-1',
        vatAmount: null,
        sourceFreshAt: null,
      }),
    ]);
    const [item] = (await service.listRecoveries()).items;
    expect(item!.sourceFiscalDocumentNo).toBe('REF-1');
    expect(item!.sourceFiscalDocumentType).toBeNull();
    expect(item!.sourcePurchaseOrderNo).toBeNull();
    expect(item!.vatAmount).toBeNull();
    expect(item!.sourceFreshAt).toBeNull();
    expect(item!.submittedAt).toBeNull();
    expect(item!.confirmedAt).toBeNull();
    expect(item!.expectedAt).toBeNull();
    expect(item!.receivedAt).toBeNull();
    // freshness falls back to updatedAt
    expect(item!.freshness.at).toBe('2026-05-10T10:00:00.000Z');
    expect(item!.freshness.ageSeconds).toBe(7200);
  });

  it('freshness: age is whole seconds rounded down, stale only strictly after 24 hours, never negative', async () => {
    freezeClock();
    const { prisma, service } = makeEnv();
    const at = (msAgo: number) => new Date(NOW.getTime() - msAgo);
    prisma.finVatRecovery.findMany.mockResolvedValue([
      recoveryRow({ sourceFreshAt: at(1999) }),
      recoveryRow({ sourceFreshAt: at(86_400_000) }),
      recoveryRow({ sourceFreshAt: at(86_401_000) }),
      recoveryRow({ sourceFreshAt: new Date(NOW.getTime() + 60_000) }),
    ]);
    const f = (await service.listRecoveries()).items.map((i) => i.freshness);
    expect(f[0]).toMatchObject({ ageSeconds: 1, stale: false });
    expect(f[1]).toMatchObject({ ageSeconds: 86_400, stale: false });
    expect(f[2]).toMatchObject({ ageSeconds: 86_401, stale: true });
    expect(f[3]).toMatchObject({ ageSeconds: 0, stale: false });
  });
});

describe('VatService.upsertRecovery: input validation (nothing runs in the DB)', () => {
  async function rejects(service: VatService, dto: unknown, who: unknown, type: new (...a: never[]) => Error) {
    await expect(service.upsertRecovery(dto as never, who as never)).rejects.toBeInstanceOf(type);
  }

  it('an actor from another tenant is Forbidden, before any other check', async () => {
    const { prisma, service } = makeEnv();
    await rejects(service, input({ sourceFiscalDocumentId: 'garbage', status: 'bogus' }), { ...(actor as object), tenantId: 'other' }, ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['not a uuid', 'abc'],
    ['empty', ''],
    ['version digit 9', '11111111-1111-9111-8111-111111111111'],
    ['version digit 0', '11111111-1111-0111-8111-111111111111'],
    ['variant digit c', '11111111-1111-4111-c111-111111111111'],
    ['non-hex letter', '1111111g-1111-4111-8111-111111111111'],
    ['leading junk', 'x11111111-1111-4111-8111-111111111111'],
    ['trailing junk', '11111111-1111-4111-8111-111111111111x'],
    ['too short last group', '11111111-1111-4111-8111-11111111111'],
  ])('actor id that is %s is rejected', async (_n, id) => {
    const { prisma, service } = makeEnv();
    await rejects(service, input(), { ...(actor as object), id }, BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a non-string source document id is rejected', async () => {
    const { service } = makeEnv();
    await rejects(service, input({ sourceFiscalDocumentId: 42 }), actor, BadRequestException);
    await rejects(service, input({ sourceFiscalDocumentId: undefined }), actor, BadRequestException);
  });

  it('upper-case uuids and every RFC version digit 1-8 / variant 8,9,a,b are accepted', async () => {
    for (const id of [
      'AAAAAAAA-AAAA-4AAA-BAAA-AAAAAAAAAAAA',
      '11111111-1111-1111-8111-111111111111',
      '11111111-1111-8111-9111-111111111111',
      '11111111-1111-5111-a111-111111111111',
    ]) {
      const { service } = makeEnv();
      await expect(service.upsertRecovery(input({ sourceFiscalDocumentId: id }), actor)).resolves.toBeDefined();
    }
  });

  it('a malformed purchase order id is rejected, an absent one is fine', async () => {
    const { prisma, service } = makeEnv();
    await rejects(service, input({ sourcePurchaseOrderId: 'nope' }), actor, BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await expect(service.upsertRecovery(input(), actor)).resolves.toBeDefined();
  });

  it('an unknown status is rejected', async () => {
    const { prisma, service } = makeEnv();
    await rejects(service, input({ status: 'paid' }), actor, BadRequestException);
    await rejects(service, input({ status: undefined }), actor, BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['calculated', 'claimable', 'submitted', 'confirmed', 'expected', 'received'])(
    'status "%s" is accepted and stored',
    async (status) => {
      const { tx, service } = makeEnv();
      await service.upsertRecovery(input({ status }), actor);
      const data = (tx.finVatRecovery.create.mock.calls[0]![0] as any).data;
      expect(data.status).toBe(status);
    },
  );

  it('"unavailable" requires a non-blank reason', async () => {
    const { prisma, service } = makeEnv();
    await rejects(service, input({ status: 'unavailable' }), actor, BadRequestException);
    await rejects(service, input({ status: 'unavailable', unavailableReason: '' }), actor, BadRequestException);
    await rejects(service, input({ status: 'unavailable', unavailableReason: '   \n ' }), actor, BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a reason on a non-unavailable status is not required and is not stored', async () => {
    const { tx, service } = makeEnv();
    await service.upsertRecovery(input({ status: 'claimable', unavailableReason: 'ignored' }), actor);
    expect((tx.finVatRecovery.create.mock.calls[0]![0] as any).data.unavailableReason).toBeNull();
  });

  it('unparseable sourceFreshAt or expectedAt is rejected; empty string is treated as absent', async () => {
    const { prisma, service } = makeEnv();
    await rejects(service, input({ sourceFreshAt: 'yesterday' }), actor, BadRequestException);
    await rejects(service, input({ expectedAt: 'soon' }), actor, BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const { tx, service: s2 } = makeEnv();
    await s2.upsertRecovery(input({ sourceFreshAt: '', expectedAt: '' }), actor);
    const data = (tx.finVatRecovery.create.mock.calls[0]![0] as any).data;
    expect(data.sourceFreshAt).toBeNull();
    expect(data.expectedAt).toBeNull();
  });
});

describe('VatService.upsertRecovery: source document rules', () => {
  it('looks the document up by id within the tenant, takes the advisory lock first, and runs Serializable', async () => {
    const { tx, prisma, service } = makeEnv();
    await service.upsertRecovery(input(), actor);
    expect(tx.fiscalDocument.findFirst).toHaveBeenCalledWith({ where: { id: DOC_ID, tenantId: TENANT } });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect((tx.$executeRaw.mock.calls[0]![0] as { values: unknown[] }).values).toEqual([`vat-recovery:${TENANT}:${DOC_ID}`]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0]![1]).toEqual({ isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    expect(tx.finVatRecovery.findUnique).toHaveBeenCalledWith({ where: { sourceFiscalDocumentId: DOC_ID } });
  });

  it('unknown or foreign document is NotFound', async () => {
    const { tx, service } = makeEnv();
    tx.fiscalDocument.findFirst.mockResolvedValue(null);
    await expect(service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.finVatRecovery.create).not.toHaveBeenCalled();
  });

  it.each([
    ['customer invoice', { entityType: 'customer_invoice', docType: 'supplier_invoice' }],
    ['no entity type and a non-supplier doc type', { entityType: null, docType: 'sales_invoice' }],
    ['other entity type even with supplier-looking doc type', { entityType: 'other', docType: 'supplier_x' }],
  ])('recovery from a non-supplier document is rejected: %s', async (_n, over) => {
    const { tx, service } = makeEnv();
    tx.fiscalDocument.findFirst.mockResolvedValue(fiscalDoc(over));
    await expect(service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.finVatRecovery.create).not.toHaveBeenCalled();
  });

  it.each([
    ['supplier entity type, any doc type', { entityType: 'supplier_invoice', docType: 'whatever' }],
    ['no entity type, supplier_ doc type', { entityType: null, docType: 'supplier_act' }],
    ['no entity type, supplier_ doc type in capitals', { entityType: null, docType: 'SUPPLIER_ACT' }],
  ])('recovery from a supplier document is accepted: %s', async (_n, over) => {
    const { tx, service } = makeEnv();
    tx.fiscalDocument.findFirst.mockResolvedValue(fiscalDoc(over));
    await expect(service.upsertRecovery(input(), actor)).resolves.toBeDefined();
    expect(tx.finVatRecovery.create).toHaveBeenCalledTimes(1);
  });

  it('a document without a vat amount is a Conflict, unless the recovery is marked unavailable', async () => {
    const { tx, service } = makeEnv();
    tx.fiscalDocument.findFirst.mockResolvedValue(fiscalDoc({ vatAmount: null }));
    await expect(service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.upsertRecovery(input({ status: 'unavailable', unavailableReason: 'no vat on doc' }), actor),
    ).resolves.toBeDefined();
    const data = (tx.finVatRecovery.create.mock.calls[0]![0] as any).data;
    expect(data.vatAmount).toBeNull();
  });
});

describe('VatService.upsertRecovery: linked purchase order', () => {
  it('locks and checks the order: unknown order is NotFound, cancelled order is a Conflict', async () => {
    const { tx, service } = makeEnv();
    tx.$queryRaw.mockResolvedValue([]);
    await expect(service.upsertRecovery(input({ sourcePurchaseOrderId: PO_ID }), actor)).rejects.toBeInstanceOf(NotFoundException);
    tx.$queryRaw.mockResolvedValue([{ status: 'cancelled' }]);
    await expect(service.upsertRecovery(input({ sourcePurchaseOrderId: PO_ID }), actor)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.finVatRecovery.create).not.toHaveBeenCalled();
  });

  it('takes the order advisory lock and reads the order row scoped to the tenant', async () => {
    const { tx, service } = makeEnv();
    await service.upsertRecovery(input({ sourcePurchaseOrderId: PO_ID }), actor);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect((tx.$executeRaw.mock.calls[1]![0] as { values: unknown[] }).values).toEqual([purchaseOrderInboundLockKey(TENANT, PO_ID)]);
    expect((tx.$queryRaw.mock.calls[0]![0] as { values: unknown[] }).values).toEqual([PO_ID, TENANT]);
    expect((tx.finVatRecovery.create.mock.calls[0]![0] as any).data.sourcePurchaseOrderId).toBe(PO_ID);
  });

  it('any non-cancelled order status is fine', async () => {
    const { tx, service } = makeEnv();
    tx.$queryRaw.mockResolvedValue([{ status: 'draft' }]);
    await expect(service.upsertRecovery(input({ sourcePurchaseOrderId: PO_ID }), actor)).resolves.toBeDefined();
  });

  it('no order given: no order lock or lookup and sourcePurchaseOrderId is null', async () => {
    const { tx, service } = makeEnv();
    await service.upsertRecovery(input(), actor);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect((tx.finVatRecovery.create.mock.calls[0]![0] as any).data.sourcePurchaseOrderId).toBeNull();
  });

  it('an update without an order keeps the order already linked (and re-validates it)', async () => {
    const { tx, service } = makeEnv();
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ sourcePurchaseOrderId: PO_ID, revision: 3 }));
    tx.$queryRaw.mockResolvedValue([{ status: 'cancelled' }]);
    await expect(service.upsertRecovery(input({ expectedRevision: 3 }), actor)).rejects.toBeInstanceOf(ConflictException);
    tx.$queryRaw.mockResolvedValue([{ status: 'confirmed' }]);
    await service.upsertRecovery(input({ expectedRevision: 3 }), actor);
    expect((tx.finVatRecovery.update.mock.calls[0]![0] as any).data.sourcePurchaseOrderId).toBe(PO_ID);
  });

  it('a new order in the input replaces the linked one', async () => {
    const { tx, service } = makeEnv();
    const other = '44444444-4444-4444-8444-444444444444';
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ sourcePurchaseOrderId: PO_ID, revision: 1 }));
    await service.upsertRecovery(input({ expectedRevision: 1, sourcePurchaseOrderId: other }), actor);
    expect((tx.finVatRecovery.update.mock.calls[0]![0] as any).data.sourcePurchaseOrderId).toBe(other);
  });
});

describe('VatService.upsertRecovery: create vs update and revision', () => {
  it('creates revision 1 with a generated id bound to the fiscal document', async () => {
    const { tx, service } = makeEnv();
    await service.upsertRecovery(input(), actor);
    expect(tx.finVatRecovery.update).not.toHaveBeenCalled();
    const arg = tx.finVatRecovery.create.mock.calls[0]![0] as any;
    expect(arg.data.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(arg.data.sourceFiscalDocumentId).toBe(DOC_ID);
    expect(arg.data.revision).toBe(1);
    expect(arg.include).toEqual({
      sourceFiscalDocument: { select: { docNo: true, docType: true, issuedAt: true } },
      sourcePurchaseOrder: { select: { poNo: true } },
    });
  });

  it('an expectedRevision is ignored when creating', async () => {
    const { tx, service } = makeEnv();
    await expect(service.upsertRecovery(input({ expectedRevision: 99 }), actor)).resolves.toBeDefined();
    expect(tx.finVatRecovery.create).toHaveBeenCalledTimes(1);
  });

  it('updating an existing recovery without expectedRevision is a BadRequest', async () => {
    const { tx, service } = makeEnv();
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow());
    await expect(service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.finVatRecovery.update).not.toHaveBeenCalled();
  });

  it('a stale expectedRevision (including 0) is a Conflict', async () => {
    const { tx, service } = makeEnv();
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ revision: 3 }));
    await expect(service.upsertRecovery(input({ expectedRevision: 2 }), actor)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.upsertRecovery(input({ expectedRevision: 0 }), actor)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.upsertRecovery(input({ expectedRevision: 4 }), actor)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.finVatRecovery.update).not.toHaveBeenCalled();
  });

  it('a matching expectedRevision updates the same row and bumps the revision by one', async () => {
    const { tx, service } = makeEnv();
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ id: 'rec-9', revision: 3 }));
    await service.upsertRecovery(input({ expectedRevision: 3, status: 'claimable' }), actor);
    expect(tx.finVatRecovery.create).not.toHaveBeenCalled();
    const arg = tx.finVatRecovery.update.mock.calls[0]![0] as any;
    expect(arg.where).toEqual({ id: 'rec-9' });
    expect(arg.data.revision).toEqual({ increment: 1 });
    expect(arg.data.status).toBe('claimable');
    expect(arg.data).not.toHaveProperty('id');
    expect(arg.data).not.toHaveProperty('sourceFiscalDocumentId');
    expect(arg.include).toEqual({
      sourceFiscalDocument: { select: { docNo: true, docType: true, issuedAt: true } },
      sourcePurchaseOrder: { select: { poNo: true } },
    });
  });

  it('order of checks: missing vat amount is reported before a missing revision', async () => {
    const { tx, service } = makeEnv();
    tx.fiscalDocument.findFirst.mockResolvedValue(fiscalDoc({ vatAmount: null }));
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow());
    await expect(service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('VatService.upsertRecovery: what is persisted', () => {
  it('copies company, currency, vat amount, provider and doc number from the fiscal document', async () => {
    freezeClock();
    const { tx, service } = makeEnv();
    const doc = fiscalDoc({ vatAmount: dec('99.9') });
    tx.fiscalDocument.findFirst.mockResolvedValue(doc);
    await service.upsertRecovery(input({ status: 'claimable' }), actor);
    const data = (tx.finVatRecovery.create.mock.calls[0]![0] as any).data;
    expect(data).toMatchObject({
      tenantId: TENANT,
      companyId: 'company-1',
      status: 'claimable',
      currencyCode: 'EUR',
      vatAmount: doc.vatAmount,
      source: 'diadoc',
      sourceReference: 'INV-7',
      unavailableReason: null,
    });
  });

  it('unavailable: vat amount is dropped and the trimmed reason is stored', async () => {
    const { tx, service } = makeEnv();
    await service.upsertRecovery(input({ status: 'unavailable', unavailableReason: '  not issued  ' }), actor);
    const data = (tx.finVatRecovery.create.mock.calls[0]![0] as any).data;
    expect(data.vatAmount).toBeNull();
    expect(data.unavailableReason).toBe('not issued');
  });

  it('sourceFreshAt: input wins, else the existing value, else null', async () => {
    const { tx, service } = makeEnv();
    await service.upsertRecovery(input({ sourceFreshAt: '2026-05-09T00:00:00.000Z' }), actor);
    expect((tx.finVatRecovery.create.mock.calls[0]![0] as any).data.sourceFreshAt).toEqual(new Date('2026-05-09T00:00:00.000Z'));
    await service.upsertRecovery(input(), actor);
    expect((tx.finVatRecovery.create.mock.calls[1]![0] as any).data.sourceFreshAt).toBeNull();
    const kept = new Date('2026-05-01T00:00:00.000Z');
    tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ sourceFreshAt: kept, revision: 1 }));
    await service.upsertRecovery(input({ expectedRevision: 1 }), actor);
    expect((tx.finVatRecovery.update.mock.calls[0]![0] as any).data.sourceFreshAt).toBe(kept);
    await service.upsertRecovery(input({ expectedRevision: 1, sourceFreshAt: '2026-05-09T00:00:00.000Z' }), actor);
    expect((tx.finVatRecovery.update.mock.calls[1]![0] as any).data.sourceFreshAt).toEqual(new Date('2026-05-09T00:00:00.000Z'));
  });

  it('evidence: existing evidence is kept, input evidence is merged over it, document identity always wins', async () => {
    const { tx, service } = makeEnv();
    tx.finVatRecovery.findUnique.mockResolvedValue(
      recoveryRow({ revision: 1, evidenceJson: { keep: 1, over: 'old', fiscalDocumentNo: 'FORGED' } }),
    );
    await service.upsertRecovery(
      input({ expectedRevision: 1, evidence: { over: 'new', extra: true, fiscalDocumentId: 'FORGED' } }),
      actor,
    );
    const evidence = (tx.finVatRecovery.update.mock.calls[0]![0] as any).data.evidenceJson;
    expect(evidence).toEqual({
      keep: 1,
      over: 'new',
      extra: true,
      fiscalDocumentId: DOC_ID,
      fiscalDocumentNo: 'INV-7',
      fiscalDocumentType: 'supplier_invoice',
    });
  });

  it('evidence from a malformed stored value (array, string, null) starts from empty', async () => {
    for (const bad of [[1, 2], 'text', null]) {
      const { tx, service } = makeEnv();
      tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ revision: 1, evidenceJson: bad }));
      await service.upsertRecovery(input({ expectedRevision: 1 }), actor);
      expect((tx.finVatRecovery.update.mock.calls[0]![0] as any).data.evidenceJson).toEqual({
        fiscalDocumentId: DOC_ID,
        fiscalDocumentNo: 'INV-7',
        fiscalDocumentType: 'supplier_invoice',
      });
    }
  });

  it('returns the saved recovery in API shape', async () => {
    const { service } = makeEnv();
    const out = await service.upsertRecovery(input({ status: 'claimable' }), actor);
    expect(out).toMatchObject({ sourceFiscalDocumentId: DOC_ID, status: 'claimable', vatAmount: '12.50', revision: 1, currencyCode: 'EUR' });
  });
});

describe('VatService.upsertRecovery: status timestamps', () => {
  beforeEach(() => freezeClock());

  async function save(status: string, existing: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
    const env = makeEnv();
    if (existing) env.tx.finVatRecovery.findUnique.mockResolvedValue(recoveryRow({ revision: 1, ...existing }));
    const dto = input({ status, unavailableReason: status === 'unavailable' ? 'why' : undefined, ...(existing ? { expectedRevision: 1 } : {}), ...extra });
    await env.service.upsertRecovery(dto, actor);
    const call = existing ? env.tx.finVatRecovery.update : env.tx.finVatRecovery.create;
    return (call.mock.calls[0]![0] as any).data as Record<string, Date | null>;
  }

  it('a new recovery stamps only the timestamp that matches its status', async () => {
    expect(await save('submitted', null)).toMatchObject({ submittedAt: NOW, confirmedAt: null, expectedAt: null, receivedAt: null });
    expect(await save('confirmed', null)).toMatchObject({ submittedAt: null, confirmedAt: NOW, expectedAt: null, receivedAt: null });
    expect(await save('expected', null)).toMatchObject({ submittedAt: null, confirmedAt: null, expectedAt: NOW, receivedAt: null });
    expect(await save('received', null)).toMatchObject({ submittedAt: null, confirmedAt: null, expectedAt: null, receivedAt: NOW });
    for (const s of ['calculated', 'claimable', 'unavailable']) {
      expect(await save(s, null)).toMatchObject({ submittedAt: null, confirmedAt: null, expectedAt: null, receivedAt: null });
    }
  });

  it('an existing stamp is never overwritten by the same status again, and survives other statuses', async () => {
    const old = {
      submittedAt: new Date('2026-01-01T00:00:00.000Z'),
      confirmedAt: new Date('2026-01-02T00:00:00.000Z'),
      expectedAt: new Date('2026-01-03T00:00:00.000Z'),
      receivedAt: new Date('2026-01-04T00:00:00.000Z'),
    };
    for (const s of ['submitted', 'confirmed', 'expected', 'received', 'claimable', 'calculated']) {
      expect(await save(s, old)).toMatchObject(old);
    }
  });

  it('moving to a status stamps it now when it was empty, keeping the other stamps', async () => {
    const stamps = { submittedAt: new Date('2026-01-01T00:00:00.000Z'), confirmedAt: null, expectedAt: null, receivedAt: null };
    expect(await save('confirmed', stamps)).toMatchObject({ submittedAt: stamps.submittedAt, confirmedAt: NOW, expectedAt: null, receivedAt: null });
    expect(await save('received', stamps)).toMatchObject({ submittedAt: stamps.submittedAt, receivedAt: NOW });
    expect(await save('expected', stamps)).toMatchObject({ expectedAt: NOW });
    expect(await save('submitted', { ...stamps, submittedAt: null })).toMatchObject({ submittedAt: NOW });
  });

  it('an explicit expectedAt in the input wins over every status default and over the stored value', async () => {
    const want = new Date('2026-06-01T00:00:00.000Z');
    for (const s of ['expected', 'claimable']) {
      expect(await save(s, null, { expectedAt: '2026-06-01T00:00:00.000Z' })).toMatchObject({ expectedAt: want });
      expect(await save(s, { expectedAt: new Date('2026-01-03T00:00:00.000Z') }, { expectedAt: '2026-06-01T00:00:00.000Z' })).toMatchObject({ expectedAt: want });
    }
  });
});

describe('VatService.upsertRecovery: audit trail', () => {
  it('records a durable audit event inside the transaction and remembers it after commit', async () => {
    freezeClock();
    const { tx, audit, service } = makeEnv();
    await service.upsertRecovery(input({ status: 'claimable' }), actor);
    expect(audit!.recordEventDurably).toHaveBeenCalledTimes(1);
    const [event, eventId, usedTx] = audit!.recordEventDurably.mock.calls[0]! as [any, string, unknown];
    expect(event).toEqual({
      actorUserId: ACTOR_ID,
      actorLogin: 'accountant',
      action: 'vat_recovery.updated',
      entityType: 'vat_recovery',
      entityId: expect.any(String),
      entityLabel: 'INV-7',
      detail: {
        status: 'claimable',
        revision: 1,
        currencyCode: 'EUR',
        vatAmount: '12.50',
        source: 'diadoc',
        sourceFreshAt: null,
        },
    });
    expect(event.entityId).toBe((tx.finVatRecovery.create.mock.calls[0]![0] as any).data.id);
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(usedTx).toBe(tx);
    expect(audit!.rememberEvent).toHaveBeenCalledWith({ eventId: 'audit-1' });
  });

  it('audit detail shows the fresh time as ISO and a null vat amount for unavailable recoveries', async () => {
    const { audit, service } = makeEnv();
    await service.upsertRecovery(
      input({ status: 'unavailable', unavailableReason: 'x', sourceFreshAt: '2026-05-09T00:00:00.000Z' }),
      actor,
    );
    const event = audit!.recordEventDurably.mock.calls[0]![0] as any;
    expect(event.detail.vatAmount).toBeNull();
    expect(event.detail.sourceFreshAt).toBe('2026-05-09T00:00:00.000Z');
    expect(event.detail.status).toBe('unavailable');
  });

  it('works without an audit service, and does not remember an empty audit result', async () => {
    const noAudit = makeEnv({ audit: false });
    await expect(noAudit.service.upsertRecovery(input(), actor)).resolves.toBeDefined();
    const { audit, service } = makeEnv();
    audit!.recordEventDurably.mockResolvedValue(null);
    await service.upsertRecovery(input(), actor);
    expect(audit!.rememberEvent).not.toHaveBeenCalled();
  });

  it('a failed transaction records nothing in memory', async () => {
    const { tx, audit, service } = makeEnv();
    tx.fiscalDocument.findFirst.mockResolvedValue(null);
    await expect(service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(audit!.recordEventDurably).not.toHaveBeenCalled();
    expect(audit!.rememberEvent).not.toHaveBeenCalled();
  });
});

describe('VatService.upsertRecovery: serializable retry', () => {
  const known = (code: string, meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test', meta });

  function failTimes(env: ReturnType<typeof makeEnv>, n: number, err: unknown) {
    let calls = 0;
    env.prisma.$transaction.mockImplementation(async (fn: (t: unknown) => unknown) => {
      calls += 1;
      if (calls <= n) throw err;
      return fn(env.tx);
    });
  }

  it.each([
    ['P2034 write conflict', known('P2034')],
    ['P2002 unique race', known('P2002')],
    ['P2010 with serialization failure 40001', known('P2010', { code: '40001' })],
  ])('retries on %s and succeeds on a later attempt', async (_n, err) => {
    const env = makeEnv();
    failTimes(env, 3, err);
    await expect(env.service.upsertRecovery(input(), actor)).resolves.toBeDefined();
    expect(env.prisma.$transaction).toHaveBeenCalledTimes(4);
  });

  it('gives up after four attempts and throws the last error', async () => {
    const env = makeEnv();
    const err = known('P2034');
    failTimes(env, 10, err);
    await expect(env.service.upsertRecovery(input(), actor)).rejects.toBe(err);
    expect(env.prisma.$transaction).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['other prisma code', known('P2025')],
    ['P2010 with a different raw code', known('P2010', { code: '23505' })],
    ['P2010 without meta', known('P2010')],
    ['a plain error', new Error('db down')],
  ])('does not retry %s', async (_n, err) => {
    const env = makeEnv();
    failTimes(env, 10, err);
    await expect(env.service.upsertRecovery(input(), actor)).rejects.toBe(err);
    expect(env.prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('business errors raised inside the transaction are not retried', async () => {
    const env = makeEnv();
    env.tx.fiscalDocument.findFirst.mockResolvedValue(null);
    await expect(env.service.upsertRecovery(input(), actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(env.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
