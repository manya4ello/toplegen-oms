import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import { ProcurementController } from './procurement.controller';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';

const TENANT = 'tenant-1';
const SUPPLIER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SUPPLIER_ID = '66666666-6666-4666-8666-666666666666';
const RECORD_ID = '33333333-3333-4333-8333-333333333333';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: TENANT,
  login: 'operator@example.test',
  displayName: 'Operator',
  roles: ['purchaser'],
  permissions: ['purchase_order.read', 'purchase_order.write'],
};

type Company = { id: string; displayName: string };
type Row = Record<string, unknown>;

/** A stored direct-trade row; override only what the case is about. */
function tradeRow(over: Row = {}): Row {
  return {
    id: RECORD_ID,
    tenantId: TENANT,
    recordNo: 'TRD-2026-0147',
    mode: 'historical_completed',
    status: 'recorded',
    supplierCompanyId: SUPPLIER_ID,
    supplierCompanyName: 'M.Rossi',
    customerCompanyId: null,
    customerCompanyName: null,
    purchaseReference: '32P',
    purchaseDate: new Date('2026-06-09T00:00:00.000Z'),
    purchaseCurrencyCode: 'EUR',
    purchaseGoodsAmount: new Prisma.Decimal(10528.15),
    purchaseAdditionalCost: null,
    purchaseTotalAmount: new Prisma.Decimal(10528.15),
    saleReference: null,
    saleDate: null,
    saleCurrencyCode: null,
    saleTotalAmount: null,
    incoterm: null,
    carrierName: null,
    trackingRef: null,
    linesJson: [{ description: 'Ship.124 M.Rossi 32P', quantity: 1, uom: 'pcs' }],
    notes: null,
    sourceThreadId: null,
    sourceMessageId: null,
    sourceActivityId: null,
    createdByUserId: actor.id,
    createdByName: actor.displayName,
    operationKeyHash: 'operation-hash',
    requestHash: 'request-hash',
    voidedAt: null,
    voidedByUserId: null,
    voidedByName: null,
    voidReason: null,
    createdAt: new Date('2026-08-27T02:04:30.000Z'),
    updatedAt: new Date('2026-08-27T02:04:30.000Z'),
    ...over,
  };
}

const voidedRow = (over: Row = {}) =>
  tradeRow({
    status: 'voided',
    recordNo: 'TRD-2026-0162',
    voidedAt: new Date('2026-09-02T12:36:00.000Z'),
    voidedByUserId: actor.id,
    voidedByName: actor.displayName,
    voidReason: 'Duplicate of TRD-2026-0163',
    ...over,
  });

const passthroughIdempotency = () => ({
  run: jest.fn(async (_context, operation) => ({ response: await operation(), replayed: false })),
});

/**
 * A service over a transaction whose record table answers with whatever the case
 * puts in `records`; the CRM table answers from `companies`.
 */
function tradeService(parts: { records?: Row; companies?: Company[]; idempotency?: unknown } = {}) {
  const companies = parts.companies ?? [];
  const records = {
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue(null),
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn(({ data }: { data: Row }) => ({
      ...data,
      createdAt: new Date('2026-08-09T08:00:00.000Z'),
      updatedAt: new Date('2026-08-09T08:00:00.000Z'),
    })),
    update: jest.fn(),
    ...parts.records,
  };
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue(companies),
    procDirectTradeRecord: records,
    crmCompany: {
      findFirst: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(companies.find((company) => company.id === where.id) ?? null),
      ),
      findMany: jest.fn().mockResolvedValue(companies),
    },
    communicationMessageLink: { create: jest.fn() },
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    procDirectTradeRecord: records,
  };
  const audit = {
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
  };
  const service = new DirectTradeRecordService(
    prisma as never,
    { getTenantId: () => TENANT } as never,
    audit as never,
    (parts.idempotency ?? passthroughIdempotency()) as never,
  );
  return { service, tx, prisma, audit, records };
}

/** One stored row that `void` and `restore` read and update, as the table would. */
function singleRecord(initial: Row) {
  let current = initial;
  const update = jest.fn(({ data }: { data: Row }) => {
    current = { ...current, ...data, updatedAt: new Date('2026-08-27T03:00:00.000Z') };
    return current;
  });
  return { findFirst: jest.fn(() => current), update, read: () => current };
}

const realIdempotency = () => new IdempotencyService({ connectionEnabled: false } as never);

const createRequest = {
  mode: 'historical_completed' as const,
  supplierCompanyId: SUPPLIER_ID,
  purchaseReference: '32P',
  purchaseDate: '2026-06-09',
  purchaseCurrencyCode: 'EUR',
  purchaseTotalAmount: 10528.15,
  lines: [{ description: 'Ship.124 M.Rossi 32P', quantity: 1, uom: 'pcs' }],
};

describe('direct trade controller wiring', () => {
  it('requires both record read and create authority for operation lookup', () => {
    expect(Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      ProcurementController.prototype.findDirectTradeCreateOutcome,
    )).toEqual(['purchase_order.read', 'purchase_order.write']);
  });

  it('forwards the browser owner fence while retaining unbound legacy create calls', () => {
    const directTrade = { create: jest.fn().mockResolvedValue({ id: 'trade-1' }) };
    const controller = new ProcurementController(
      undefined as never, undefined as never, undefined as never,
      undefined as never, undefined as never, directTrade as never,
      undefined as never, undefined as never,
    );
    const body = { mode: 'historical_completed' } as never;
    void controller.createDirectTradeRecord(body, actor, 'key', actor.tenantId, actor.id);
    expect(directTrade.create).toHaveBeenCalledWith(body, actor, 'key', {
      tenantId: actor.tenantId, userId: actor.id,
    });
    void controller.createDirectTradeRecord(body, actor, 'legacy-key');
    expect(directTrade.create).toHaveBeenLastCalledWith(body, actor, 'legacy-key', undefined);
    expect(() => controller.createDirectTradeRecord(body, actor, 'key', actor.tenantId))
      .toThrow('Both expected owner headers are required together');
  });
});

describe('creating a direct trade record', () => {
  it('records the CRM supplier a name-only request resolves to', async () => {
    const { service, records } = tradeService({ companies: [{ id: SUPPLIER_ID, displayName: 'KOVA' }] });

    await service.create(
      { ...createRequest, supplierCompanyId: undefined, supplierCompanyName: 'KOVA', purchaseReference: 'KOVA-PO-001' },
      actor,
      'name-only-kova-create',
    );

    expect(records.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ supplierCompanyId: SUPPLIER_ID, supplierCompanyName: 'KOVA' }),
    });
  });

  it('keeps carrier, tracking and the exact money of a direct purchase, and audits the create', async () => {
    const { service, records, audit } = tradeService({ companies: [{ id: SUPPLIER_ID, displayName: 'KOVA' }] });
    const auditEvent = { id: 'audit-1', action: 'procurement.direct_trade_record_created' };
    audit.recordEventDurably.mockResolvedValue(auditEvent);

    const result = await service.create(
      {
        mode: 'direct_active',
        supplierCompanyId: SUPPLIER_ID,
        purchaseReference: '300726',
        purchaseDate: '2026-07-30',
        purchaseCurrencyCode: 'eur',
        purchaseGoodsAmount: 34775.07,
        purchaseAdditionalCost: 1327.76,
        purchaseTotalAmount: 36102.83,
        incoterm: 'CIP Herzliya',
        carrierName: 'UPS',
        trackingRef: '1ZW934660465379438',
        lines: [{ description: 'Cutting tools', quantity: 1, uom: 'lot' }],
      },
      actor,
      'agent-import-300726',
    );

    expect(result).toMatchObject({
      mode: 'direct_active',
      status: 'needs_follow_up',
      carrierName: 'UPS',
      trackingRef: '1ZW934660465379438',
      purchaseCurrencyCode: 'EUR',
      purchaseTotalAmount: '36102.83',
    });
    expect(records.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        supplierCompanyName: 'KOVA',
        purchaseGoodsAmount: new Prisma.Decimal(34775.07),
        purchaseAdditionalCost: new Prisma.Decimal(1327.76),
        purchaseTotalAmount: new Prisma.Decimal(36102.83),
      }),
    });
    expect(audit.rememberEvent).toHaveBeenCalledWith(auditEvent);
  });

  describe('with an idempotency key', () => {
    function replayingService() {
      let stored: Row | null = null;
      const harness = tradeService({
        companies: [{ id: SUPPLIER_ID, displayName: 'M.Rossi' }],
        records: {
          findUnique: jest.fn(() => stored),
          create: jest.fn(({ data }: { data: Row }) => {
            stored = { ...data, createdAt: new Date('2026-08-27T02:00:00.000Z'), updatedAt: new Date('2026-08-27T02:00:00.000Z') };
            return stored;
          }),
        },
      });
      return harness;
    }

    it('replays the same request without a second record or audit event', async () => {
      const { service, records, audit } = replayingService();

      const first = await service.create(createRequest, actor, 'stable-form-operation');
      const replay = await service.create(createRequest, actor, 'stable-form-operation');

      expect(replay.id).toBe(first.id);
      expect(records.create).toHaveBeenCalledTimes(1);
      expect(audit.recordEventDurably).toHaveBeenCalledTimes(1);
    });

    it('refuses the same key for a different request', async () => {
      const { service, records } = replayingService();
      await service.create(createRequest, actor, 'stable-form-operation');

      await expect(
        service.create({ ...createRequest, purchaseTotalAmount: 99 }, actor, 'stable-form-operation'),
      ).rejects.toThrow('Idempotency-Key was already used for a different direct trade record');
      expect(records.create).toHaveBeenCalledTimes(1);
    });

    it('requires the key', async () => {
      const { service } = tradeService();

      await expect(service.create(createRequest, actor)).rejects.toMatchObject({ status: 400 });
    });
  });

  it('refuses an actor from another tenant', async () => {
    const { service, records } = tradeService();

    await expect(
      service.create(createRequest, { ...actor, tenantId: 'tenant-2' }, 'key'),
    ).rejects.toMatchObject({ status: 403 });
    expect(records.create).not.toHaveBeenCalled();
  });
});

describe('a supplier invoice cannot be recorded twice', () => {
  // `live` is what the table holds for the invoice; the service decides from it
  // whether the new entry is the same document. The query-side filtering of the
  // table (tenant, supplier, voided) runs on PostgreSQL in direct-trade-record.pg.spec.ts.
  const VOSSBERG: Company = { id: SUPPLIER_ID, displayName: 'Vossberg' };
  const liveRow = (over: Row = {}) =>
    tradeRow({
      id: 'trd-1',
      recordNo: 'TRD-2026-0162',
      supplierCompanyId: SUPPLIER_ID,
      supplierCompanyName: 'Vossberg',
      purchaseReference: 'БИ-00004242',
      ...over,
    });
  const request = (over: Row = {}) => ({
    ...createRequest,
    supplierCompanyId: SUPPLIER_ID,
    purchaseReference: 'БИ-00004242',
    ...over,
  });
  const enter = (parts: { live?: Row[]; companies?: Company[] }, over: Row = {}) => {
    const harness = tradeService({
      companies: parts.companies ?? [VOSSBERG],
      records: { findMany: jest.fn().mockResolvedValue(parts.live ?? []) },
    });
    return { ...harness, attempt: () => harness.service.create(request(over) as never, actor, `key-${Math.random()}`) };
  };
  const refusal = async (attempt: () => Promise<unknown>) =>
    attempt().then(() => null, (reason: { response: Record<string, unknown> }) => reason.response);

  it('refuses a second entry of an invoice already recorded, naming the record that exists', async () => {
    const { attempt, records } = enter({ live: [liveRow()] });

    const response = await refusal(attempt);

    expect(response).toMatchObject({
      code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
      existingRecordId: 'trd-1',
      existingRecordNo: 'TRD-2026-0162',
      message: expect.stringContaining('TRD-2026-0162'),
    });
    expect(records.create).not.toHaveBeenCalled();
  });

  it('looks only at live records of the current tenant', async () => {
    const { attempt, records } = enter({});

    await attempt();

    expect(records.findMany.mock.calls[0]![0].where).toMatchObject({
      tenantId: TENANT,
      status: { not: 'voided' },
    });
  });

  it.each([
    ['spacing and case', { purchaseReference: '  би-00004242 ' }],
    ['a legacy row that names the supplier only by text', { supplierCompanyId: null, supplierCompanyName: 'Vossberg' }],
    ['a legacy supplier name typed with extra spaces', { supplierCompanyId: null, supplierCompanyName: '  Vossberg   ' }],
  ])('treats a stored invoice that differs only by %s as the same document', async (_name, stored) => {
    const { attempt } = enter({ live: [liveRow(stored)] });

    expect(await refusal(attempt)).toMatchObject({ code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordId: 'trd-1' });
  });

  it.each([
    ['a hyphenated number against a bare one', { purchaseReference: '96043195' }, { purchaseReference: '96-043-195' }],
    ['a supplier with the same display name but another id', {}, { supplierCompanyId: OTHER_SUPPLIER_ID }],
  ])('lets through %s', async (_name, stored, entered) => {
    const { attempt, records } = enter(
      {
        live: [liveRow(stored)],
        companies: [VOSSBERG, { id: OTHER_SUPPLIER_ID, displayName: 'Vossberg' }],
      },
      entered,
    );

    await expect(attempt()).resolves.toBeDefined();
    expect(records.create).toHaveBeenCalledTimes(1);
  });

  it('fails closed when a legacy row\'s supplier name is shared by several CRM companies, whichever supplier is being entered', async () => {
    const { attempt } = enter(
      {
        live: [liveRow({ supplierCompanyId: null, supplierCompanyName: 'Vossberg' })],
        companies: [VOSSBERG, { id: OTHER_SUPPLIER_ID, displayName: 'Vossberg' }, { id: '77777777-7777-4777-8777-777777777777', displayName: 'Unrelated Tools' }],
      },
      { supplierCompanyId: '77777777-7777-4777-8777-777777777777' },
    );

    expect(await refusal(attempt)).toMatchObject({
      code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
      message: expect.stringContaining('shared by multiple CRM companies'),
    });
  });

  it('fails closed when a live invoice of the same number belongs to a supplier name no CRM company carries', async () => {
    const { attempt } = enter({ live: [liveRow({ supplierCompanyId: null, supplierCompanyName: 'Vanished Supplier' })] });

    const response = await refusal(attempt);

    expect(response).toMatchObject({ code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS' });
    expect(response).not.toHaveProperty('existingRecordId');
  });

  it('does not look for a twin when the trade has no invoice number', async () => {
    const { attempt, records } = enter({ live: [liveRow()] }, { purchaseReference: '' });

    await expect(attempt()).resolves.toBeDefined();
    expect(records.findMany).not.toHaveBeenCalled();
  });

  describe('when the supplier is only a name', () => {
    const named = (name: string) => ({ supplierCompanyId: undefined, supplierCompanyName: name });

    it.each([
      ['in another case', 'vOSSBERG', 'Vossberg'],
      ['with extra spaces', 'Vossberg   Tools', 'Vossberg Tools'],
    ])('finds the linked record of the CRM supplier it resolves to, %s', async (_name, typed, crmName) => {
      const { attempt } = enter(
        { live: [liveRow({ supplierCompanyName: crmName })], companies: [{ id: SUPPLIER_ID, displayName: crmName }] },
        named(typed),
      );

      expect(await refusal(attempt)).toMatchObject({ code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordId: 'trd-1' });
    });

    it('resolves a name typed in another case to the CRM company, whatever name the record saved', async () => {
      const { attempt } = enter(
        {
          live: [liveRow({ supplierCompanyName: 'Name saved before a rename' })],
          companies: [{ id: SUPPLIER_ID, displayName: 'Vossberg Tools' }],
        },
        named('vOSSBERG tools'),
      );

      expect(await refusal(attempt)).toMatchObject({ code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordId: 'trd-1' });
    });

    it('finds the linked record by the name saved on it after the CRM company was renamed', async () => {
      const { attempt } = enter(
        {
          live: [liveRow({ recordNo: 'TRD-2026-0163', supplierCompanyName: 'Vossberg Tools' })],
          companies: [{ id: SUPPLIER_ID, displayName: 'Renamed Vossberg Tools' }],
        },
        named('Vossberg  Tools'),
      );

      expect(await refusal(attempt)).toMatchObject({ code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordNo: 'TRD-2026-0163' });
    });

    it('refuses to guess when the name matches several CRM companies, before looking at any record', async () => {
      const { attempt, records } = enter(
        { companies: [VOSSBERG, { id: OTHER_SUPPLIER_ID, displayName: 'Vossberg' }] },
        named('Vossberg'),
      );

      expect(await refusal(attempt)).toMatchObject({ code: 'DIRECT_TRADE_SUPPLIER_AMBIGUOUS' });
      expect(records.findMany).not.toHaveBeenCalled();
    });

    it('fails closed when an unresolvable name meets a live invoice of another identity', async () => {
      const { attempt } = enter(
        {
          live: [liveRow({ supplierCompanyName: 'Renamed Vossberg Tools' })],
          companies: [{ id: SUPPLIER_ID, displayName: 'Renamed Vossberg Tools' }],
        },
        named('Vossberg Tools'),
      );

      const response = await refusal(attempt);

      expect(response).toMatchObject({
        code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
        message: expect.stringContaining('Select the intended supplier'),
      });
      expect(response).not.toHaveProperty('existingRecordId');
    });

    it('fails closed when several unlinked legacy rows carry the name', async () => {
      const legacy = (id: string, recordNo: string) =>
        liveRow({ id, recordNo, supplierCompanyId: null, supplierCompanyName: 'Vossberg Tools' });
      const { attempt } = enter(
        {
          live: [legacy('trd-a', 'TRD-2026-0165'), legacy('trd-b', 'TRD-2026-0166')],
          companies: [{ id: SUPPLIER_ID, displayName: 'Renamed Vossberg Tools' }],
        },
        named('Vossberg Tools'),
      );

      const response = await refusal(attempt);

      expect(response).toMatchObject({ code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS' });
      expect(response).not.toHaveProperty('existingRecordId');
    });
  });

  it('fails closed, without naming a record, when a legacy name-only row could belong to either same-name supplier', async () => {
    const { attempt } = enter(
      {
        live: [liveRow({ supplierCompanyId: null, supplierCompanyName: 'Vossberg' })],
        companies: [VOSSBERG, { id: OTHER_SUPPLIER_ID, displayName: 'Vossberg' }],
      },
      { supplierCompanyId: OTHER_SUPPLIER_ID },
    );

    const response = await refusal(attempt);

    expect(response).toMatchObject({
      code: 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS',
      message: expect.stringContaining('legacy'),
    });
    expect(response).not.toHaveProperty('existingRecordId');
  });
});

describe('voiding a direct trade record', () => {
  function voidingService() {
    const row = singleRecord(tradeRow({ notes: 'Duplicate correction record' }));
    const harness = tradeService({ records: row, idempotency: realIdempotency() });
    return { ...harness, row };
  }
  const voidIt = (service: DirectTradeRecordService, reason: string, key: string, id = RECORD_ID) =>
    service.void(id, { reason }, actor, key);

  it('voids a record once, keeps its evidence and writes one durable audit event', async () => {
    const { service, row, audit, tx } = voidingService();

    const result = await voidIt(service, '  Duplicate of TRD-2026-0146  ', 'void-0147');

    expect(result).toMatchObject({
      id: RECORD_ID,
      status: 'voided',
      voidedByUserId: actor.id,
      voidedByName: actor.displayName,
      voidReason: 'Duplicate of TRD-2026-0146',
      notes: 'Duplicate correction record',
      lines: [{ description: 'Ship.124 M.Rossi 32P', quantity: 1, uom: 'pcs' }],
    });
    expect(row.update).toHaveBeenCalledWith({
      where: { id: RECORD_ID },
      data: expect.objectContaining({ status: 'voided', voidedAt: expect.any(Date) }),
    });
    expect(audit.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'procurement.direct_trade_record_voided',
        entityId: RECORD_ID,
        detail: expect.objectContaining({ reason: 'Duplicate of TRD-2026-0146' }),
      }),
      expect.any(String),
      tx,
    );
    expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('answers a repeated void with the same reason, under the same or a fresh key, without voiding or auditing again', async () => {
    const { service, row, audit } = voidingService();
    const first = await voidIt(service, 'Duplicate of TRD-2026-0146', 'void-0147');

    const sameKey = await voidIt(service, 'Duplicate of TRD-2026-0146', 'void-0147');
    const freshKey = await voidIt(service, 'Duplicate of TRD-2026-0146', 'void-0147-again');

    expect(sameKey).toMatchObject({ status: 'voided', voidReason: first.voidReason });
    expect(freshKey).toMatchObject({ status: 'voided', voidReason: first.voidReason });
    expect(row.update).toHaveBeenCalledTimes(1);
    expect(audit.recordEventDurably).toHaveBeenCalledTimes(1);
  });

  it('refuses to void again with a different reason', async () => {
    const { service } = voidingService();
    await voidIt(service, 'Duplicate of TRD-2026-0146', 'void-0147');

    await expect(voidIt(service, 'Superseded by corrected source evidence', 'void-other')).rejects.toThrow(
      'Direct trade record is already voided with a different reason',
    );
  });

  it('refuses to reuse a void key for another record or another reason', async () => {
    const { service } = voidingService();
    await voidIt(service, 'Duplicate of TRD-2026-0146', 'void-0147');

    await expect(
      voidIt(service, 'Duplicate of TRD-2026-0146', 'void-0147', '44444444-4444-4444-8444-444444444444'),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }) });
    await expect(
      voidIt(service, 'Superseded by corrected source evidence', 'void-0147'),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }) });
  });

  it('requires a reason of at least five characters', async () => {
    const { service, row } = voidingService();

    await expect(voidIt(service, ' no ', 'void-short')).rejects.toMatchObject({ status: 400 });
    expect(row.update).not.toHaveBeenCalled();
  });
});

describe('restoring a mistakenly voided direct trade', () => {
  function restoringService(initial: Row, liveTwins: Row[] = []) {
    const row = singleRecord(initial);
    const harness = tradeService({
      records: { ...row, findMany: jest.fn().mockResolvedValue(liveTwins) },
      companies: [{ id: SUPPLIER_ID, displayName: String(initial.supplierCompanyName) }],
      idempotency: realIdempotency(),
    });
    return { ...harness, row };
  }
  const restore = (service: DirectTradeRecordService, key = 'restore-0162') =>
    service.restore(RECORD_ID, { reason: '  Voided the original instead of the twin  ' }, actor, key);

  it('returns the canon to the working list under its original number and audits the restore', async () => {
    const { service, row, audit } = restoringService(voidedRow());

    const restored = await restore(service);

    expect(restored).toMatchObject({ status: 'recorded', recordNo: 'TRD-2026-0162', voidedAt: null, voidReason: null });
    expect(row.read().voidedByUserId).toBeNull();
    expect(audit.recordEventDurably.mock.calls[0]![0]).toMatchObject({
      action: 'procurement.direct_trade_record_restored',
      entityLabel: 'TRD-2026-0162',
      detail: {
        reason: 'Voided the original instead of the twin',
        previousVoidReason: 'Duplicate of TRD-2026-0163',
        restoredStatus: 'recorded',
      },
    });
  });

  it.each([
    ['historical_completed', 'recorded'],
    ['direct_active', 'needs_follow_up'],
  ])('brings a %s trade back as %s', async (mode, status) => {
    const { service } = restoringService(voidedRow({ mode }));

    expect((await restore(service)).status).toBe(status);
  });

  it('does not restore a voided invoice while a replacement carrying it is live', async () => {
    const replacement = tradeRow({ id: '44444444-4444-4444-8444-444444444444', recordNo: 'TRD-2026-0163', purchaseReference: '32P' });
    const initial = voidedRow({ purchaseReference: '32P' });
    const { service, row, audit } = restoringService(initial, [replacement]);

    await expect(restore(service)).rejects.toMatchObject({
      response: {
        code: 'DIRECT_TRADE_INVOICE_DUPLICATE',
        existingRecordId: replacement.id,
        existingRecordNo: 'TRD-2026-0163',
      },
    });

    expect(row.read()).toEqual(initial);
    expect(row.update).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('treats restoring an already-live record as a no-op, not an error', async () => {
    const { service, row, audit } = restoringService(tradeRow());

    const result = await restore(service);

    expect(result.status).toBe('recorded');
    expect(row.update).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('requires a reason of at least five characters', async () => {
    const { service } = restoringService(voidedRow());

    await expect(
      service.restore(RECORD_ID, { reason: ' no ' }, actor, 'restore-short'),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('requires an idempotency key', async () => {
    const { service } = restoringService(voidedRow());

    await expect(
      service.restore(RECORD_ID, { reason: 'Voided by mistake' }, actor),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('finding direct trade records', () => {
  const orderBy = (findMany: jest.Mock) => findMany.mock.calls.at(-1)![0].orderBy;
  const searchClauses = (findMany: jest.Mock) =>
    findMany.mock.calls.at(-1)![0].where.OR as Array<Record<string, unknown>>;

  it('leaves voided records out of the working list unless asked', async () => {
    const { service, records } = tradeService();

    await service.list(undefined, undefined, false);
    expect(records.findMany.mock.calls.at(-1)![0].where).toMatchObject({ tenantId: TENANT, status: { not: 'voided' } });

    await service.list(undefined, undefined, true);
    expect(records.findMany.mock.calls.at(-1)![0].where).toEqual({ tenantId: TENANT });
  });

  it('refuses an unknown mode', async () => {
    const { service } = tradeService();

    await expect(service.list(undefined, 'sold_on_credit')).rejects.toMatchObject({ status: 400 });
  });

  it('matches an invoice number, so skip-if-exists finds the live record', async () => {
    const { service, records } = tradeService();

    await service.list('БИ-00004242');

    expect(searchClauses(records.findMany)).toContainEqual({
      purchaseReference: { contains: 'БИ-00004242', mode: 'insensitive' },
    });
  });

  it.each([
    ['a plain total', '6623.14'],
    ['a grouped, comma-decimal total', '6 623,14'],
  ])('reads %s as the same document amount', async (_name, typed) => {
    const { service, records } = tradeService();

    await service.list(typed, undefined, false, undefined, { ...actor, permissions: [...actor.permissions, 'pricing.cost.read'] });
    const clauses = searchClauses(records.findMany);

    const totals = clauses.filter((clause) => 'purchaseTotalAmount' in clause);
    expect(totals).toHaveLength(1);
    expect((totals[0]!.purchaseTotalAmount as Prisma.Decimal).toString()).toBe('6623.14');
    expect(clauses).toContainEqual({ recordNo: { contains: typed, mode: 'insensitive' } });
  });

  it('does not invent an amount clause for a non-numeric search', async () => {
    const { service, records } = tradeService();

    await service.list('Vossberg');

    expect(searchClauses(records.findMany).some((clause) => 'purchaseTotalAmount' in clause)).toBe(false);
  });

  it.each([
    [undefined, [{ createdAt: 'desc' }, { id: 'desc' }]],
    ['created_asc', [{ createdAt: 'asc' }, { id: 'asc' }]],
    ['record_asc', [{ recordNo: 'asc' }, { id: 'asc' }]],
    ['record_desc', [{ recordNo: 'desc' }, { id: 'desc' }]],
    ['purchase_date_asc', [{ purchaseDate: 'asc' }, { id: 'asc' }]],
    ['purchase_date_desc', [{ purchaseDate: 'desc' }, { id: 'desc' }]],
    ['supplier_asc', [{ supplierCompanyName: 'asc' }, { id: 'asc' }]],
  ])('sorts %s with a stable id tie-breaker', async (sort, expected) => {
    const { service, records } = tradeService();

    await service.list(undefined, undefined, false, sort);

    expect(orderBy(records.findMany)).toEqual(expected);
  });

  it('rejects an unknown sort instead of silently ignoring it', async () => {
    const { service } = tradeService();

    await expect(service.list(undefined, undefined, false, 'amount_desc')).rejects.toMatchObject({ status: 400 });
  });

  describe('as a page', () => {
    // Three live and two voided rows in register order, answered by mode, status, order and window.
    function register() {
      const rows = [
        { id: 'L1', recordNo: 'TRD-1', status: 'recorded', mode: 'historical_completed' },
        { id: 'V1', recordNo: 'TRD-2', status: 'voided', mode: 'historical_completed' },
        { id: 'L2', recordNo: 'TRD-3', status: 'needs_follow_up', mode: 'direct_active' },
        { id: 'V2', recordNo: 'TRD-4', status: 'voided', mode: 'direct_active' },
        { id: 'L3', recordNo: 'TRD-5', status: 'recorded', mode: 'historical_completed' },
      ];
      const matching = (where: { status?: string | { not: string }; mode?: string }) =>
        rows.filter(
          (row) =>
            (where.mode === undefined || row.mode === where.mode) &&
            (where.status === undefined
              ? true
              : typeof where.status === 'string'
                ? row.status === where.status
                : row.status !== where.status.not),
        );
      return tradeService({
        records: {
          findMany: jest.fn(({ where, skip, take }) =>
            Promise.resolve(matching(where).slice(skip, skip + take).map((row) => tradeRow(row))),
          ),
          count: jest.fn(({ where }) => Promise.resolve(matching(where).length)),
        },
      });
    }
    const ids = (page: { items: Array<{ id: string }> }) => page.items.map((item) => item.id);

    it('puts every live record ahead of voided evidence, across a page boundary', async () => {
      const { service } = register();

      const page = await service.listPage(undefined, undefined, true, 'record_asc', 3, 2);

      expect(ids(page)).toEqual(['L3', 'V1', 'V2']);
      expect(page).toMatchObject({ total: 5, voidedTotal: 2, limit: 3, offset: 2 });
      expect(ids(await service.listPage(undefined, undefined, true, 'record_asc', 2, 0))).toEqual(['L1', 'L2']);
      expect(ids(await service.listPage(undefined, undefined, true, 'record_asc', 2, 4))).toEqual(['V2']);
    });

    it('counts and lists only live records unless voided ones are asked for, and still reports how many are voided', async () => {
      const { service } = register();

      const page = await service.listPage(undefined, undefined, false, 'record_asc', 50, 0);

      expect(ids(page)).toEqual(['L1', 'L2', 'L3']);
      expect(page).toMatchObject({ total: 3, voidedTotal: 2 });
    });

    it('applies the same filters to the live rows and to the count of voided evidence', async () => {
      const { service } = register();

      const page = await service.listPage(undefined, 'historical_completed', true, 'record_asc', 50, 0);

      expect(ids(page)).toEqual(['L1', 'L3', 'V1']);
      expect(page).toMatchObject({ total: 3, voidedTotal: 1 });
    });

    it('reads the count and the page in one repeatable-read snapshot', async () => {
      const { service, prisma } = register();

      await service.listPage();

      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      });
    });

    it('bounds the window: at most 200 rows, at least one, never a negative offset', async () => {
      const { service } = register();

      expect(await service.listPage(undefined, undefined, false, undefined, 500, 0)).toMatchObject({ limit: 200 });
      expect(await service.listPage(undefined, undefined, false, undefined, 0, 0)).toMatchObject({ limit: 1 });
      expect(await service.listPage(undefined, undefined, false, undefined, Number.NaN, -5)).toMatchObject({ limit: 50, offset: 0 });
    });

    it('exposes the continuation and terminates after all live and voided rows', async () => {
      const { service } = register();
      const collected: string[] = [];
      let offset = 0;
      for (;;) {
        const page = await service.listPage(undefined, undefined, true, 'record_asc', 2, offset);
        collected.push(...ids(page));
        if (!page.hasMore) {
          expect(page.nextOffset).toBeNull();
          break;
        }
        expect(page.nextOffset).toBeGreaterThan(offset);
        offset = page.nextOffset!;
      }
      expect(collected).toEqual(['L1', 'L2', 'L3', 'V1', 'V2']);
      expect(new Set(collected).size).toBe(5);
      expect(await service.listPage(undefined, undefined, true, 'record_asc', 2, 100)).toMatchObject({
        items: [], hasMore: false, nextOffset: null,
      });
    });
    it('keeps agent search independent of hidden supplier names and amounts', async () => {
      const { service, records } = tradeService();
      await service.listPage('123.00', undefined, false, undefined, 20, 0, { customerFacingSearch: true });
      expect(records.findMany.mock.calls[0][0].where.OR).toEqual([
        { recordNo: { contains: '123.00', mode: 'insensitive' } },
        { customerCompanyName: { contains: '123.00', mode: 'insensitive' } },
        { saleReference: { contains: '123.00', mode: 'insensitive' } },
        { trackingRef: { contains: '123.00', mode: 'insensitive' } },
      ]);
    });
    it('uses UTC calendar dates and excludes delivered or closed work from arrival follow-up', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-11-04T23:30:00.000Z'));
      try {
        const { service, records } = tradeService();
        await service.listPage(undefined, undefined, false, 'arrival_asc', 20, 0, { arrival: 'overdue', stage: 'supplier_ordered' });
        expect(records.findMany.mock.calls[0][0].where).toMatchObject({
          trackingStage: 'supplier_ordered', expectedArrivalDate: { lt: new Date('2026-11-04T00:00:00.000Z') },
          AND: [{ OR: [{ trackingStage: null }, { trackingStage: { notIn: ['delivered', 'closed'] } }] }],
        });
        expect(records.findMany.mock.calls[0][0].orderBy).toEqual([{ expectedArrivalDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]);
        await service.listPage(undefined, undefined, false, undefined, 20, 0, { arrival: 'due_week' });
        expect(records.findMany.mock.calls[1][0].where.expectedArrivalDate).toEqual({
          gte: new Date('2026-11-04T00:00:00.000Z'), lt: new Date('2026-11-11T00:00:00.000Z'),
        });
        await expect(service.listPage(undefined, undefined, false, undefined, 20, 0, { stage: 'paid' })).rejects.toThrow('Unsupported');
      } finally { jest.useRealTimers(); }
    });
  });
});
