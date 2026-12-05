/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { stableStringify } from '../common/idempotency.service';
import type { AuthUser } from '../auth/auth.types';
import { FinanceLedgerService } from './finance-ledger.service';

// Unit tests for the receivables/payables ledger (risks С-24, Д-18..Д-20).
// The database is an in-memory fake that honours `where` / `select`, so a
// query that loses its filter returns the wrong (decoy) row and the test sees
// it. Nothing here needs PostgreSQL; finance-ledger.pg.spec.ts covers SQL.

type Row = Record<string, any>;

const D = (value: string | number) => new Prisma.Decimal(value);
const fx = (value: unknown) =>
  value === null || value === undefined
    ? value
    : new Prisma.Decimal(value as Prisma.Decimal.Value).toFixed(2);
const sha = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const TENANT = 'default';
const OTHER_TENANT = 'other-tenant';
const ENTRY_ID = '2222abcd-2222-4222-8222-22222222beef'; // hex letters: lock keys must lower-case
const OTHER_ENTRY_ID = '88888888-8888-4888-8888-888888888888';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_DOC_ID = '33333333-3333-4333-8333-999999999999';
const RETURN_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_RETURN_ID = '44444444-4444-4444-8444-999999999999';
const FISCAL_ID = '55555555-5555-4555-8555-555555555555';
const DISC_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_DISC_ID = '66666666-6666-4666-8666-999999999999';
const ORDER_ID = '77777777-7777-4777-8777-777777777777';
const OTHER_ORDER_ID = '77777777-7777-4777-8777-999999999999';
const KEY = 'op-key-0001';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const actor = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: TENANT,
  login: 'accountant',
  displayName: 'Anna Accountant',
  permissions: [],
} as unknown as AuthUser;

function entryRow(over: Row = {}): Row {
  return {
    id: ENTRY_ID,
    tenantId: TENANT,
    kind: 'receivable',
    companyId: 'company-1',
    companyName: 'Acme Tools',
    referenceType: 'sales_order',
    referenceNo: 'SO-1042',
    currencyCode: 'USD',
    amount: '40.00',
    originalAmount: D('100.00'),
    openAmount: D('40.00'),
    settledAmount: D('60.00'),
    revision: 3,
    dueDate: '2026-12-01',
    status: 'current',
    note: 'old note',
    followUpOwner: null,
    followUpPriority: null,
    nextFollowUpAt: null,
    reconciliationState: 'open',
    resolutionOutcome: null,
    resolutionReason: null,
    resolutionDocumentId: null,
    resolutionDocumentNo: null,
    sourceSalesOrderId: null,
    ...over,
  };
}

/** A row of another tenant placed first, so an unfiltered query returns it. */
function decoyEntry(over: Row = {}): Row {
  return entryRow({
    id: OTHER_ENTRY_ID,
    tenantId: OTHER_TENANT,
    referenceNo: 'DECOY-1',
    revision: 90,
    ...over,
  });
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Date) &&
      !(value instanceof Prisma.Decimal)
    ) {
      if ('not' in value) return row[key] !== value.not;
      throw new Error(`fake db: unsupported filter on ${key}`);
    }
    return row[key] === value;
  });
}

function project(row: Row | undefined, select?: Row): Row | null {
  if (!row) return null;
  if (!select) return { ...row };
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, on]) => on)
      .map(([key]) => [key, row[key]]),
  );
}

function applyData(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && 'increment' in value) {
      row[key] = (row[key] as number) + (value.increment as number);
    } else {
      row[key] = value;
    }
  }
}

function model(rows: Row[]) {
  return {
    findFirst: jest.fn(async (args: { where: Row; select?: Row }) =>
      project(rows.find((row) => matches(row, args.where)), args.select),
    ),
    findUnique: jest.fn(async (args: { where: Row }) => {
      const compound = Object.values(args?.where ?? {});
      if (compound.length !== 1 || !compound[0] || typeof compound[0] !== 'object') {
        throw new Error('fake db: findUnique needs one compound unique key');
      }
      return project(rows.find((row) => matches(row, compound[0] as Row)));
    }),
    count: jest.fn(
      async (args: { where: Row }) =>
        rows.filter((row) => matches(row, args.where)).length,
    ),
    create: jest.fn(async (args: { data: Row }) => {
      rows.push({ ...args.data });
      return { ...args.data };
    }),
    update: jest.fn(async (args: { where: Row; data: Row }) => {
      const row = rows.find((candidate) => matches(candidate, args.where));
      if (!row) throw new Error('fake db: update target not found');
      applyData(row, args.data);
      return { ...row };
    }),
  };
}

// any[]: rows are read back by index in assertions.
interface Seed {
  entries?: any[];
  operations?: any[];
  events?: any[];
  discrepancies?: any[];
  documents?: any[];
  returns?: any[];
  salesOrders?: any[];
  fiscalDocuments?: any[];
  connectionEnabled?: boolean;
  activeTenant?: string;
}

function makeHarness(seed: Seed = {}) {
  const store: Required<Omit<Seed, 'connectionEnabled' | 'activeTenant'>> & {
    locks: string[];
    lockSql: string[];
  } = {
    entries: seed.entries ?? [decoyEntry(), entryRow()],
    operations: seed.operations ?? [],
    events: seed.events ?? [],
    discrepancies: seed.discrepancies ?? [],
    documents: seed.documents ?? [],
    returns: seed.returns ?? [],
    salesOrders: seed.salesOrders ?? [],
    fiscalDocuments: seed.fiscalDocuments ?? [],
    locks: [] as string[],
    lockSql: [] as string[],
  };
  const buildModels = () => ({
    finBalanceEntry: model(store.entries),
    finBalanceOperation: model(store.operations),
    finBalanceEvent: model(store.events),
    finBalanceDiscrepancy: model(store.discrepancies),
    docLinkedDocument: model(store.documents),
    returnRequest: model(store.returns),
    salesOrder: model(store.salesOrders),
    fiscalDocument: model(store.fiscalDocuments),
  });
  const tx = {
    ...buildModels(),
    $executeRaw: jest.fn(async (query: Prisma.Sql) => {
      store.locks.push(query.values[0] as string);
      store.lockSql.push(query.sql);
      return 1;
    }),
  };
  const prisma = {
    connectionEnabled: seed.connectionEnabled ?? true,
    ...buildModels(),
    $transaction: jest.fn(
      async (handler: (client: typeof tx) => unknown, _options?: unknown) =>
        handler(tx),
    ),
  };
  let auditSeq = 0;
  const audit = {
    recordEventDurably: jest.fn(async (event: Row) => ({
      id: `audit-${++auditSeq}`,
      action: event.action,
    })),
    rememberEvent: jest.fn(),
  };
  const service = new FinanceLedgerService(
    prisma as never,
    { getTenantId: () => seed.activeTenant ?? TENANT } as never,
    audit as never,
  );
  const entry = (id = ENTRY_ID) =>
    store.entries.find((row) => row.id === id && row.tenantId === TENANT)!;
  const auditCall = (action: string) =>
    audit.recordEventDurably.mock.calls.find(
      (call: any[]) => call[0].action === action,
    ) as any[] | undefined;
  return { service, store, tx, prisma, audit, entry, auditCall };
}

type Harness = ReturnType<typeof makeHarness>;

function noWrites(h: Harness) {
  expect(h.tx.finBalanceEntry.update).not.toHaveBeenCalled();
  expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
  expect(h.audit.rememberEvent).not.toHaveBeenCalled();
}

// ---------------------------------------------------------------------------
// Shared operation pipeline (runOperation): idempotency, guards, locking.
// ---------------------------------------------------------------------------
describe('FinanceLedgerService operation pipeline', () => {
  const setStatus = (h: Harness, input: Row, key: string | undefined = KEY, id = ENTRY_ID) =>
    h.service.updateStatus(id, input as never, actor, key);

  it('records the operation with hashed key, request hash and final response', async () => {
    const h = makeHarness();
    const input = { status: 'overdue', note: 'called', expectedRevision: 3 };
    const response = await setStatus(h, input);

    expect(h.store.operations).toHaveLength(1);
    const op = h.store.operations[0];
    expect(op).toMatchObject({
      tenantId: TENANT,
      balanceEntryId: ENTRY_ID,
      actorUserId: actor.id,
      kind: 'status_updated',
      operationKeyHash: sha(KEY),
      requestHash: sha(stableStringify(input)),
      expectedRevision: 3,
    });
    expect(op.id).toMatch(UUID_RE);
    expect(op.responseJson).toEqual(response);
    expect(h.store.events[0].operationId).toBe(op.id);
  });

  it('replays the stored response for the same key and request without writing again', async () => {
    const h = makeHarness();
    const first = await setStatus(h, { status: 'overdue', note: 'a' });
    h.audit.rememberEvent.mockClear();
    h.tx.finBalanceEntry.update.mockClear();

    // Same request with keys in another order hashes the same.
    const second = await setStatus(h, { note: 'a', status: 'overdue' });

    expect(second).toEqual(first);
    expect(h.store.operations).toHaveLength(1);
    expect(h.store.events).toHaveLength(1);
    expect(h.tx.finBalanceEntry.update).not.toHaveBeenCalled();
    expect(h.audit.rememberEvent).not.toHaveBeenCalled();
    expect(h.entry().revision).toBe(4);
  });

  it('rejects reuse of a key with a different request', async () => {
    const h = makeHarness();
    await setStatus(h, { status: 'overdue' });
    await expect(setStatus(h, { status: 'scheduled' })).rejects.toThrow(
      ConflictException,
    );
    expect(h.entry().status).toBe('overdue');
    expect(h.store.operations).toHaveLength(1);
  });

  it('treats the same key on a different operation kind or key as a new operation', async () => {
    const h = makeHarness();
    const a = await setStatus(h, { status: 'overdue' });
    const b = await h.service.reschedule(
      ENTRY_ID,
      { dueDate: '2027-01-15' } as never,
      actor,
      KEY,
    );
    const c = await setStatus(h, { status: 'overdue' }, 'op-key-0002');
    expect(new Set([a.eventId, b.eventId, c.eventId]).size).toBe(3);
    expect(c.revision).toBe(6);
    expect(h.store.operations.map((op) => op.kind)).toEqual([
      'status_updated',
      'rescheduled',
      'status_updated',
    ]);
  });

  it('takes the operation lock (lower-cased entry id) and the entry lock inside the transaction', async () => {
    const h = makeHarness();
    await setStatus(h, { status: 'overdue' });
    expect(h.store.locks).toEqual([
      `finance-operation:${TENANT}:${actor.id}:${ENTRY_ID}:status_updated:${sha(KEY)}`,
      `finance-entry:${TENANT}:${ENTRY_ID}`,
    ]);
    for (const sql of h.store.lockSql) {
      expect(sql).toContain('pg_advisory_xact_lock');
    }
    expect(h.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('refuses to run without PostgreSQL', async () => {
    const h = makeHarness({ connectionEnabled: false });
    await expect(setStatus(h, { status: 'overdue' })).rejects.toThrow(
      ConflictException,
    );
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses an actor from another tenant', async () => {
    const h = makeHarness({ activeTenant: OTHER_TENANT });
    await expect(setStatus(h, { status: 'overdue' })).rejects.toThrow(
      ForbiddenException,
    );
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses an actor whose id is not a UUID', async () => {
    const h = makeHarness();
    await expect(
      h.service.updateStatus(
        ENTRY_ID,
        { status: 'overdue' } as never,
        { ...actor, id: 'not-a-uuid' } as AuthUser,
        KEY,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    ['missing', undefined],
    ['blank', '        '],
    ['7 characters', '1234567'],
    ['201 characters', 'k'.repeat(201)],
  ])('requires an idempotency key of 8-200 characters (%s)', async (_label, key) => {
    const h = makeHarness();
    await expect(
      h.service.updateStatus(ENTRY_ID, { status: 'overdue' } as never, actor, key),
    ).rejects.toThrow(BadRequestException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('accepts keys of exactly 8 and 200 characters, trimmed before hashing', async () => {
    const h = makeHarness();
    await setStatus(h, { status: 'overdue' }, '  12345678  ');
    expect(h.store.operations[0].operationKeyHash).toBe(sha('12345678'));
    await setStatus(h, { status: 'scheduled' }, 'k'.repeat(200));
    expect(h.store.operations).toHaveLength(2);
  });

  it.each([
    ['plain text', 'entry-1'],
    ['prefixed uuid', `x${ENTRY_ID}`],
    ['suffixed uuid', `${ENTRY_ID}x`],
    ['non-string', 42],
  ])('rejects an entry id that is not a UUID (%s) with the field named', async (_l, id) => {
    const h = makeHarness();
    await expect(
      h.service.updateStatus(id as never, { status: 'overdue' } as never, actor, KEY),
    ).rejects.toThrow(/entryId/);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reports a missing entry (other tenant rows are invisible) as not found', async () => {
    const h = makeHarness({ entries: [decoyEntry({ id: ENTRY_ID })] });
    await expect(setStatus(h, { status: 'overdue' })).rejects.toThrow(
      NotFoundException,
    );
    expect(h.store.operations).toHaveLength(0);
  });

  it('operates on the requested entry of the active tenant, not another row', async () => {
    const h = makeHarness();
    const res = await setStatus(h, { status: 'overdue' });
    expect(res.entryId).toBe(ENTRY_ID);
    expect(h.store.entries[0].status).toBe('current'); // decoy untouched
    expect(h.entry().status).toBe('overdue');
  });

  it('keeps a cancelled entry read-only', async () => {
    const h = makeHarness({ entries: [entryRow({ status: 'cancelled' })] });
    await expect(setStatus(h, { status: 'overdue' })).rejects.toThrow(
      ConflictException,
    );
    noWrites(h);
    expect(h.store.operations).toHaveLength(0);
  });

  it('requires the source sales order to exist in this tenant', async () => {
    const h = makeHarness({
      entries: [entryRow({ sourceSalesOrderId: ORDER_ID })],
      salesOrders: [{ id: OTHER_ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' },
        { id: ORDER_ID, tenantId: OTHER_TENANT, origin: 'manual', status: 'confirmed' }],
    });
    await expect(setStatus(h, { status: 'overdue' })).rejects.toThrow(
      NotFoundException,
    );
    noWrites(h);
  });

  it('refuses to change an entry whose source order is historical evidence', async () => {
    const h = makeHarness({
      entries: [entryRow({ sourceSalesOrderId: ORDER_ID })],
      salesOrders: [
        { id: OTHER_ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' },
        { id: ORDER_ID, tenantId: TENANT, origin: 'external_history', status: 'historical_executed' },
      ],
    });
    await expect(setStatus(h, { status: 'overdue' })).rejects.toThrow(
      ConflictException,
    );
    noWrites(h);
  });

  it('allows an entry whose source order is operational', async () => {
    const h = makeHarness({
      entries: [entryRow({ sourceSalesOrderId: ORDER_ID })],
      salesOrders: [
        { id: OTHER_ORDER_ID, tenantId: TENANT, origin: 'external_history', status: 'historical_executed' },
        { id: ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' },
      ],
    });
    await expect(setStatus(h, { status: 'overdue' })).resolves.toMatchObject({
      revision: 4,
    });
  });

  it('rejects a stale expected revision and accepts the current one', async () => {
    const stale = makeHarness();
    await expect(
      setStatus(stale, { status: 'overdue', expectedRevision: 2 }),
    ).rejects.toThrow(ConflictException);
    noWrites(stale);

    const fresh = makeHarness();
    await expect(
      setStatus(fresh, { status: 'overdue', expectedRevision: 3 }),
    ).resolves.toMatchObject({ revision: 4 });
  });

  describe('serializable retries', () => {
    const conflict = (code: string) =>
      new Prisma.PrismaClientKnownRequestError('tx conflict', {
        code,
        clientVersion: 'test',
      });

    it.each(['P2034', 'P2002'])('retries a %s conflict and then succeeds', async (code) => {
      const h = makeHarness();
      const real = h.prisma.$transaction.getMockImplementation()!;
      h.prisma.$transaction
        .mockImplementationOnce(async () => {
          throw conflict(code);
        })
        .mockImplementationOnce(async () => {
          throw conflict(code);
        })
        .mockImplementation(real);
      await expect(setStatus(h, { status: 'overdue' })).resolves.toMatchObject({
        revision: 4,
      });
      expect(h.prisma.$transaction).toHaveBeenCalledTimes(3);
    });

    it('gives up after four attempts and rethrows the conflict', async () => {
      const h = makeHarness();
      const error = conflict('P2034');
      h.prisma.$transaction.mockImplementation(async () => {
        throw error;
      });
      await expect(setStatus(h, { status: 'overdue' })).rejects.toBe(error);
      expect(h.prisma.$transaction).toHaveBeenCalledTimes(4);
    });

    it.each([
      ['another Prisma error', () => conflict('P2025')],
      ['a plain error', () => new Error('boom')],
    ])('does not retry %s', async (_label, make) => {
      const h = makeHarness();
      const error = make();
      h.prisma.$transaction.mockImplementation(async () => {
        throw error;
      });
      await expect(setStatus(h, { status: 'overdue' })).rejects.toBe(error);
      expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });
});

// ---------------------------------------------------------------------------
// updateStatus
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.updateStatus', () => {
  it('writes the new status, trimmed note and next revision, plus event and audit', async () => {
    const h = makeHarness();
    const res = await h.service.updateStatus(
      ENTRY_ID,
      { status: 'overdue', note: '  chased by phone  ' } as never,
      actor,
      KEY,
    );

    expect(h.entry()).toMatchObject({ status: 'overdue', note: 'chased by phone', revision: 4 });
    expect(h.store.events).toHaveLength(1);
    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id });
    expect(event).toMatchObject({
      tenantId: TENANT,
      balanceEntryId: ENTRY_ID,
      eventType: 'status_updated',
      currencyCode: 'USD',
      sourceType: 'balance_operation',
      sourceId: h.store.operations[0].id,
      sourceNo: 'SO-1042',
      evidenceDocumentId: null,
      evidenceDocumentNo: null,
      sourceReturnId: null,
      sourceFiscalDocumentId: null,
      actorUserId: actor.id,
      actorName: 'Anna Accountant',
      detailJson: { previousStatus: 'current', nextStatus: 'overdue' },
    });
    expect(fx(event.signedAmount)).toBe('0.00');
    expect(fx(event.openAmountAfter)).toBe('40.00');
    expect(event.occurredAt).toBeInstanceOf(Date);

    const call = h.auditCall('balance.status_updated')!;
    expect(call[0]).toEqual({
      actorUserId: actor.id,
      actorLogin: 'accountant',
      action: 'balance.status_updated',
      entityType: 'balance_entry',
      entityId: ENTRY_ID,
      entityLabel: 'SO-1042',
      detail: {
        previousStatus: 'current',
        nextStatus: 'overdue',
        revision: 4,
        companyId: 'company-1',
        companyName: 'Acme Tools',
      },
    });
    expect(call[1]).toMatch(UUID_RE);
    expect(call[2]).toBe(h.tx); // audit is written inside the transaction
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
    expect(h.audit.rememberEvent).toHaveBeenCalledWith({
      id: 'audit-1',
      action: 'balance.status_updated',
    });
  });

  it.each([undefined, '   '])('keeps the existing note when no note text is given (%p)', async (note) => {
    const h = makeHarness();
    await h.service.updateStatus(ENTRY_ID, { status: 'scheduled', note } as never, actor, KEY);
    expect(h.entry().note).toBe('old note');
  });

  it.each(['current', 'overdue', 'scheduled'])('allows open status %s on an open entry', async (status) => {
    const h = makeHarness({ entries: [entryRow({ status: 'overdue' })] });
    await h.service.updateStatus(ENTRY_ID, { status } as never, actor, KEY);
    expect(h.entry().status).toBe(status);
  });

  it('uses the login as actor name when the actor has no display name', async () => {
    const h = makeHarness();
    await h.service.updateStatus(
      ENTRY_ID,
      { status: 'overdue' } as never,
      { ...actor, displayName: '' } as AuthUser,
      KEY,
    );
    expect(h.store.events[0].actorName).toBe('accountant');
  });

  it('falls back to the amount column when the open amount is not stored', async () => {
    const h = makeHarness({ entries: [entryRow({ openAmount: null, amount: '75.50' })] });
    await h.service.updateStatus(ENTRY_ID, { status: 'overdue' } as never, actor, KEY);
    expect(fx(h.store.events[0].openAmountAfter)).toBe('75.50');

    const zero = makeHarness({ entries: [entryRow({ openAmount: null, amount: '0.00' })] });
    await expect(
      zero.service.updateStatus(ENTRY_ID, { status: 'overdue' } as never, actor, KEY),
    ).rejects.toThrow(ConflictException);
  });
});

// ---------------------------------------------------------------------------
// reschedule
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.reschedule', () => {
  const reschedule = (h: Harness, input: Row) =>
    h.service.reschedule(ENTRY_ID, input as never, actor, KEY);

  it('moves the due date, marks the entry scheduled for follow-up and records it', async () => {
    const h = makeHarness();
    const res = await reschedule(h, { dueDate: '2027-02-28', note: ' promised ' });
    expect(h.entry()).toMatchObject({
      dueDate: '2027-02-28',
      status: 'scheduled',
      note: 'promised',
      reconciliationState: 'follow_up',
      revision: 4,
    });
    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id });
    expect(event).toMatchObject({
      eventType: 'rescheduled',
      detailJson: { previousDueDate: '2026-12-01', nextDueDate: '2027-02-28' },
    });
    expect(fx(event.signedAmount)).toBe('0.00');
    expect(fx(event.openAmountAfter)).toBe('40.00');
    expect(h.store.operations[0].kind).toBe('rescheduled');
    expect(h.auditCall('balance.rescheduled')![0].detail).toMatchObject({
      previousDueDate: '2026-12-01',
      nextDueDate: '2027-02-28',
      revision: 4,
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps the old note when none is given', async () => {
    const h = makeHarness();
    await reschedule(h, { dueDate: '2027-02-28' });
    expect(h.entry().note).toBe('old note');
  });

  it('refuses to reschedule a fully settled entry', async () => {
    const h = makeHarness({
      entries: [entryRow({ status: 'settled', amount: '0.00', openAmount: D('0') })],
    });
    await expect(reschedule(h, { dueDate: '2027-02-28' })).rejects.toThrow(
      ConflictException,
    );
    noWrites(h);
  });

  it.each([
    ['missing', undefined],
    ['blank', '  '],
    ['non-string', 20270228],
    ['wrong shape', '2027-2-28'],
    ['leading text', 'x2027-02-28'],
    ['trailing text', '2027-02-281'],
    ['letters', 'abcd-ef-gh'],
    ['month 13', '2027-13-01'],
    ['30 February', '2027-02-30'],
    ['out of range', '2027-99-99'],
  ])('rejects an invalid due date (%s) naming the field', async (_label, dueDate) => {
    const h = makeHarness();
    await expect(reschedule(h, { dueDate })).rejects.toThrow(BadRequestException);
    await expect(reschedule(h, { dueDate })).rejects.toThrow(/dueDate/);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('accepts a leap day and a padded date', async () => {
    const h = makeHarness();
    await reschedule(h, { dueDate: ' 2028-02-29 ' });
    expect(h.entry().dueDate).toBe('2028-02-29');
  });
});

// ---------------------------------------------------------------------------
// settle / confirmMatch
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.settle', () => {
  const ownDoc = (over: Row = {}) => ({
    id: DOC_ID,
    tenantId: TENANT,
    entityType: 'balance_entry',
    entityId: ENTRY_ID,
    documentNo: 'PAY-500',
    title: 'Bank confirmation',
    ...over,
  });
  const decoyDoc = () => ({
    id: OTHER_DOC_ID,
    tenantId: OTHER_TENANT,
    entityType: 'balance_entry',
    entityId: OTHER_ENTRY_ID,
    documentNo: 'DECOY-DOC',
    title: 'Decoy',
  });
  const settle = (h: Harness, input: Row) =>
    h.service.settle(
      ENTRY_ID,
      { outcome: 'paid', reason: 'customer_payment_received', ...input } as never,
      actor,
      KEY,
    );

  it('partially settles without evidence: open amount down, settled amount up, evidence pending', async () => {
    const h = makeHarness();
    const res = await settle(h, { remainingAmount: '30.00', note: ' part paid ' });

    const row = h.entry();
    expect(row.amount).toBe('30.00');
    expect(fx(row.openAmount)).toBe('30.00');
    expect(fx(row.settledAmount)).toBe('70.00');
    expect(row).toMatchObject({
      status: 'scheduled',
      reconciliationState: 'evidence_pending',
      note: 'part paid',
      resolutionOutcome: 'paid',
      resolutionReason: 'customer_payment_received',
      resolutionDocumentId: null,
      resolutionDocumentNo: null,
      revision: 4,
    });

    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id });
    expect(event).toMatchObject({
      eventType: 'settled',
      evidenceDocumentId: null,
      evidenceDocumentNo: null,
      detailJson: {
        previousOpenAmount: '40.00',
        remainingAmount: '30.00',
        outcome: 'paid',
        reason: 'customer_payment_received',
        matchingConfirmed: false,
      },
    });
    expect(fx(event.signedAmount)).toBe('-10.00');
    expect(fx(event.openAmountAfter)).toBe('30.00');
    expect(h.store.operations[0].kind).toBe('settled');
    expect(h.auditCall('balance.settled')![0].detail).toMatchObject({
      previousOpenAmount: '40.00',
      remainingAmount: '30.00',
      settledAmount: '10.00',
      evidenceDocumentId: null,
      revision: 4,
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('fully settles without evidence: settled but still evidence pending', async () => {
    const h = makeHarness();
    await settle(h, { remainingAmount: '0' });
    expect(h.entry()).toMatchObject({ status: 'settled', reconciliationState: 'evidence_pending' });
    expect(fx(h.entry().settledAmount)).toBe('100.00');
    expect(h.entry().note).toBe('old note');
  });

  it('fully settles with the entry evidence document: resolved and linked', async () => {
    const h = makeHarness({ documents: [decoyDoc(), ownDoc()] });
    await settle(h, { remainingAmount: '0.00', resolutionDocumentId: DOC_ID });
    expect(h.entry()).toMatchObject({
      status: 'settled',
      reconciliationState: 'resolved',
      resolutionDocumentId: DOC_ID,
      resolutionDocumentNo: 'PAY-500',
    });
    expect(h.store.events[0]).toMatchObject({
      evidenceDocumentId: DOC_ID,
      evidenceDocumentNo: 'PAY-500',
    });
    expect(h.auditCall('balance.settled')![0].detail.evidenceDocumentId).toBe(DOC_ID);
  });

  it('partially settles with evidence: scheduled for follow-up', async () => {
    const h = makeHarness({ documents: [ownDoc()] });
    await settle(h, { remainingAmount: '15.50', resolutionDocumentId: DOC_ID });
    expect(h.entry()).toMatchObject({ status: 'scheduled', reconciliationState: 'follow_up' });
    expect(fx(h.entry().settledAmount)).toBe('84.50');
  });

  it('refuses a remaining amount above the current open amount', async () => {
    const h = makeHarness();
    await expect(settle(h, { remainingAmount: '40.01' })).rejects.toThrow(
      BadRequestException,
    );
    noWrites(h);
  });

  it('refuses a settlement that does not change the open amount', async () => {
    const h = makeHarness();
    await expect(settle(h, { remainingAmount: '40.00' })).rejects.toThrow(
      ConflictException,
    );
    noWrites(h);
  });

  it.each([
    ['linked to another balance entry', { entityId: OTHER_ENTRY_ID }],
    ['linked to another entity type', { entityType: 'sales_order', entityId: ENTRY_ID }],
    ['of another tenant', { tenantId: OTHER_TENANT }],
  ])('refuses evidence that does not belong to this entry (%s)', async (_l, over) => {
    const h = makeHarness({ documents: [ownDoc(over)] });
    await expect(
      settle(h, { remainingAmount: '0', resolutionDocumentId: DOC_ID }),
    ).rejects.toThrow(BadRequestException);
    noWrites(h);
  });

  it('refuses an evidence document id that is not a UUID', async () => {
    const h = makeHarness({ documents: [ownDoc()] });
    await expect(
      settle(h, { remainingAmount: '0', resolutionDocumentId: 'doc-1' }),
    ).rejects.toThrow(/evidenceDocumentId/);
    noWrites(h);
  });

  describe('remaining amount validation', () => {
    it.each([
      ['a decimal comma', '1,50', '1.50'],
      ['grouped thousands', '1,234', '1234.00'],
      ['grouped thousands with a decimal comma', '1.234,50', '1234.50'],
      ['a number', 12, '12.00'],
      ['an integer string', '12', '12.00'],
      ['one decimal', '12.5', '12.50'],
      ['two decimals', '12.25', '12.25'],
      ['padding', '  12.25  ', '12.25'],
      ['a thousands separator', '1,000.00', '1000.00'],
    ])('accepts %s', async (_label, remainingAmount, stored) => {
      const h = makeHarness({
        entries: [entryRow({ amount: '2000.00', openAmount: D('2000.00') })],
      });
      await settle(h, { remainingAmount });
      expect(h.entry().amount).toBe(stored);
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['boolean', true],
      ['object', { value: '1' }],
      ['negative', '-5.00'],
      ['three decimals', '12.345'],
      ['text', 'abc'],
      ['text before digits', 'x12'],
      ['empty', ''],
      ['trailing dot', '12.'],
      ['malformed grouping', '1,2,3'],
      ['malformed mixed separators', '1,23.50'],
    ])('rejects %s naming the field', async (_label, remainingAmount) => {
      const h = makeHarness();
      await expect(settle(h, { remainingAmount })).rejects.toThrow(BadRequestException);
      await expect(settle(h, { remainingAmount })).rejects.toThrow(/remainingAmount/);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});

describe('FinanceLedgerService.confirmMatch', () => {
  const CAND_ID = '99999999-9999-4999-8999-999999999999';
  const candidate = (over: Row = {}) => ({
    id: CAND_ID,
    tenantId: TENANT,
    entityType: 'unrelated',
    entityId: 'somewhere-else',
    documentNo: 'DOC-1',
    title: 'Unrelated paper',
    ...over,
  });
  const confirm = (h: Harness, remainingAmount = '0') =>
    h.service.confirmMatch(
      ENTRY_ID,
      {
        candidateDocumentId: CAND_ID,
        remainingAmount,
        outcome: 'paid',
        reason: 'customer_payment_received',
      } as never,
      actor,
      KEY,
    );
  const harness = (doc: Row, entry: Row = {}) =>
    makeHarness({
      entries: [entryRow({ referenceType: 'manual', ...entry })],
      documents: [
        { ...candidate(), id: OTHER_DOC_ID, tenantId: OTHER_TENANT, title: 'acme tools so-1042' },
        doc,
      ],
    });

  it('confirms a matched candidate: settled, resolved, recorded as a confirmed match', async () => {
    const h = makeHarness({ documents: [candidate({ entityType: 'sales_order' })] });
    const res = await confirm(h);
    expect(h.entry()).toMatchObject({
      status: 'settled',
      reconciliationState: 'resolved',
      resolutionDocumentId: CAND_ID,
      resolutionDocumentNo: 'DOC-1',
      revision: 4,
    });
    expect(res.eventId).toBe(h.store.events[0].id);
    expect(h.store.events[0]).toMatchObject({
      eventType: 'settled',
      detailJson: expect.objectContaining({ matchingConfirmed: true }),
    });
    expect(h.store.operations[0].kind).toBe('match_confirmed');
    expect(h.auditCall('balance.match_confirmed')).toBeDefined();
    expect(h.auditCall('balance.settled')).toBeUndefined();
  });

  it('accepts a candidate whose entity type equals the entry reference type', async () => {
    const h = harness(candidate({ entityType: 'manual' }));
    await expect(confirm(h)).resolves.toMatchObject({ revision: 4 });
  });

  it('accepts a candidate whose document number carries the reference digits', async () => {
    const h = harness(candidate({ documentNo: 'INV-1042' }), { referenceNo: 'R7-1042' });
    await expect(confirm(h)).resolves.toMatchObject({ revision: 4 });
  });

  it('refuses a candidate whose number shares only other digits with the reference', async () => {
    const h = harness(candidate({ documentNo: 'INV-2' }));
    await expect(confirm(h)).rejects.toThrow(BadRequestException);
    noWrites(h);
  });

  it('does not treat a reference without trailing digits as matching any number', async () => {
    const h = harness(candidate({ documentNo: 'ANY-77' }), { referenceNo: 'SO-ABC' });
    await expect(confirm(h)).rejects.toThrow(BadRequestException);
  });

  it('accepts a candidate titled with the company name in any case', async () => {
    const h = harness(candidate({ title: 'Payment from ACME TOOLS Ltd' }));
    await expect(confirm(h)).resolves.toMatchObject({ revision: 4 });
  });

  it('accepts a candidate titled with the reference number in any case', async () => {
    const h = harness(candidate({ title: 'Wire for so-abc' }), { referenceNo: 'SO-ABC' });
    await expect(confirm(h)).resolves.toMatchObject({ revision: 4 });
  });

  it('refuses a same-tenant candidate that matches nothing', async () => {
    const h = harness(candidate());
    await expect(confirm(h)).rejects.toThrow(BadRequestException);
    noWrites(h);
  });

  it('refuses a candidate of another tenant even if it would match', async () => {
    const h = makeHarness({
      documents: [candidate({ tenantId: OTHER_TENANT, entityType: 'sales_order' })],
    });
    await expect(confirm(h)).rejects.toThrow(BadRequestException);
  });

  it('a plain settle does not accept the loosely matched candidate', async () => {
    const h = makeHarness({ documents: [candidate({ entityType: 'sales_order' })] });
    await expect(
      h.service.settle(
        ENTRY_ID,
        {
          remainingAmount: '0',
          outcome: 'paid',
          reason: 'customer_payment_received',
          resolutionDocumentId: CAND_ID,
        } as never,
        actor,
        KEY,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

// ---------------------------------------------------------------------------
// updateFollowUp
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.updateFollowUp', () => {
  const followUp = (h: Harness, input: Row) =>
    h.service.updateFollowUp(
      ENTRY_ID,
      { owner: 'Boris', priority: 'attention', nextFollowUpAt: '2026-12-10', ...input } as never,
      actor,
      KEY,
    );

  it('stores owner, priority and next date, moves to follow-up and records it', async () => {
    const h = makeHarness();
    const res = await followUp(h, { owner: '  Boris  ', note: ' call Monday ' });
    expect(h.entry()).toMatchObject({
      followUpOwner: 'Boris',
      followUpPriority: 'attention',
      nextFollowUpAt: '2026-12-10',
      note: 'call Monday',
      reconciliationState: 'follow_up',
      revision: 4,
    });
    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id });
    expect(event).toMatchObject({
      eventType: 'follow_up_updated',
      detailJson: { owner: 'Boris', priority: 'attention', nextFollowUpAt: '2026-12-10' },
    });
    expect(fx(event.openAmountAfter)).toBe('40.00');
    expect(fx(event.signedAmount)).toBe('0.00');
    expect(h.store.operations[0].kind).toBe('follow_up_updated');
    expect(h.auditCall('balance.follow_up_updated')![0].detail).toMatchObject({
      owner: 'Boris',
      priority: 'attention',
      nextFollowUpAt: '2026-12-10',
      revision: 4,
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps the old note when none is given', async () => {
    const h = makeHarness();
    await followUp(h, {});
    expect(h.entry().note).toBe('old note');
  });

  it.each(['normal', 'attention', 'critical'])('accepts priority %s', async (priority) => {
    const h = makeHarness();
    await followUp(h, { priority });
    expect(h.entry().followUpPriority).toBe(priority);
  });

  it.each(['urgent', '', undefined])('rejects priority %p', async (priority) => {
    const h = makeHarness();
    await expect(followUp(h, { priority })).rejects.toThrow(BadRequestException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined],
    ['blank', '   '],
    ['non-string', 7],
  ])('requires an owner (%s)', async (_l, owner) => {
    const h = makeHarness();
    await expect(followUp(h, { owner })).rejects.toThrow(/owner/);
    await expect(followUp(h, { owner })).rejects.toThrow(BadRequestException);
  });

  it('requires a valid next follow-up date naming the field', async () => {
    const h = makeHarness();
    await expect(followUp(h, { nextFollowUpAt: '2026-02-31' })).rejects.toThrow(
      /nextFollowUpAt/,
    );
  });

  it('refuses a follow-up on a fully settled entry', async () => {
    const h = makeHarness({
      entries: [entryRow({ status: 'settled', amount: '0.00', openAmount: D('0.00') })],
    });
    await expect(followUp(h, {})).rejects.toThrow(ConflictException);
    noWrites(h);
  });
});

// ---------------------------------------------------------------------------
// applyReturnCredit
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.applyReturnCredit', () => {
  const returnRow = (over: Row = {}): Row => ({
    id: RETURN_ID,
    tenantId: TENANT,
    returnNo: 'RMA-9',
    linkedOrderId: ORDER_ID,
    status: 'received',
    totalAmount: 'USD 25.00',
    currencyCode: 'USD',
    timelineJson: [
      { at: '2026-11-01T00:00:00.000Z', label: 'Return request created', actor: 'Ops' },
    ],
    creditNoteJson: { issued: false, amount: null, issuedAt: null },
    ...over,
  });
  const seed = (over: { ret?: Row; entry?: Row; extra?: Partial<Seed> } = {}): Seed => ({
    entries: [
      decoyEntry({ sourceSalesOrderId: OTHER_ORDER_ID }),
      entryRow({ id: '12121212-1212-4212-8212-121212121212', tenantId: TENANT, kind: 'payable', sourceSalesOrderId: ORDER_ID }),
      entryRow({ sourceSalesOrderId: ORDER_ID, ...over.entry }),
    ],
    returns: [
      returnRow({ id: OTHER_RETURN_ID, tenantId: OTHER_TENANT, linkedOrderId: OTHER_ORDER_ID, returnNo: 'DECOY' }),
      returnRow(over.ret),
    ],
    salesOrders: [{ id: ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' }],
    ...over.extra,
  });
  const credit = (h: Harness, notes?: string, key = KEY) =>
    h.service.applyReturnCredit(RETURN_ID, actor, key, notes);
  const ret = (h: Harness) =>
    h.store.returns.find((row) => row.id === RETURN_ID && row.tenantId === TENANT)!;

  it('credits the receivable of the originating order and marks the return credited', async () => {
    const h = makeHarness(seed());
    const res = await credit(h, '  damaged box  ');

    const row = h.entry();
    expect(row.amount).toBe('15.00');
    expect(fx(row.openAmount)).toBe('15.00');
    expect(fx(row.settledAmount)).toBe('85.00');
    expect(row).toMatchObject({ status: 'scheduled', reconciliationState: 'open', revision: 4 });
    // payable of the same order is untouched
    expect(h.store.entries[1].revision).toBe(3);

    const r = ret(h);
    expect(r.status).toBe('credited');
    expect(r.creditNoteJson).toEqual({
      issued: true,
      amount: 'USD 25.00',
      issuedAt: expect.any(String),
    });
    const timeline = r.timelineJson as any[];
    expect(timeline).toHaveLength(3);
    expect(timeline[0].label).toMatch(/received → credited \(damaged box\)$/);
    expect(timeline[1].label).toContain('USD 25.00');
    expect(timeline[2].label).toBe('Return request created');
    expect(timeline[0]).toMatchObject({ actor: 'Anna Accountant', at: r.creditNoteJson.issuedAt });
    expect(timeline[1]).toMatchObject({ actor: 'Anna Accountant', at: r.creditNoteJson.issuedAt });

    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id });
    expect(event).toMatchObject({
      eventType: 'return_credit',
      sourceType: 'return',
      sourceId: RETURN_ID,
      sourceReturnId: RETURN_ID,
      detailJson: { returnNo: 'RMA-9', previousOpenAmount: '40.00', creditAmount: '25.00' },
    });
    expect(fx(event.signedAmount)).toBe('-25.00');
    expect(fx(event.openAmountAfter)).toBe('15.00');

    const op = h.store.operations[0];
    expect(op.kind).toBe('return_credit');
    expect(op.balanceEntryId).toBe(ENTRY_ID);
    expect(op.requestHash).toBe(
      sha(stableStringify({ returnId: RETURN_ID, notes: 'damaged box' })),
    );
    expect(h.store.locks).toContain(`finance-return:${TENANT}:${RETURN_ID}`);

    expect(h.auditCall('balance.return_credit_applied')![0].detail).toMatchObject({
      returnId: RETURN_ID,
      returnNo: 'RMA-9',
      creditAmount: '25.00',
      openAmountAfter: '15.00',
    });
    const returnAudit = h.auditCall('return.credited')!;
    expect(returnAudit[0]).toEqual({
      actorUserId: actor.id,
      actorLogin: 'accountant',
      action: 'return.credited',
      entityType: 'return',
      entityId: RETURN_ID,
      entityLabel: 'RMA-9',
      detail: { balanceEntryId: ENTRY_ID, creditAmount: '25.00', currencyCode: 'USD' },
    });
    expect(returnAudit[1]).toMatch(UUID_RE);
    expect(returnAudit[2]).toBe(h.tx);
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(2);
  });

  it('settles and resolves the receivable when the credit equals the open amount', async () => {
    const h = makeHarness(seed({ ret: { totalAmount: 'USD 40.00' } }));
    await credit(h);
    expect(h.entry()).toMatchObject({ status: 'settled', reconciliationState: 'resolved' });
    expect(fx(h.entry().openAmount)).toBe('0.00');
    const label = (ret(h).timelineJson as any[])[0].label as string;
    expect(label).toMatch(/credited$/);
  });

  it.each([undefined, '   '])('adds no note to the timeline when notes are empty (%p)', async (notes) => {
    const h = makeHarness(seed());
    await credit(h, notes);
    expect((ret(h).timelineJson as any[])[0].label).toMatch(/received → credited$/);
  });

  it('starts a fresh timeline when the stored timeline is not a list', async () => {
    const h = makeHarness(seed({ ret: { timelineJson: { broken: true } } }));
    await credit(h);
    expect(ret(h).timelineJson).toHaveLength(2);
  });

  it.each([
    ['lower-case currency and thousands separator', 'usd 1,200.00', '1200.00', '1300.00'],
    ['decimal comma', 'USD 1,50', '1.50', '100.00'],
    ['amount without currency', '7.5', '7.50', '100.00'],
  ])('parses the return total (%s)', async (_l, totalAmount, creditAmount, open) => {
    const h = makeHarness(
      seed({ ret: { totalAmount }, entry: { amount: open, openAmount: D(open) } }),
    );
    await credit(h);
    expect(h.store.events[0].detailJson.creditAmount).toBe(creditAmount);
  });

  it('is idempotent per return: an existing credit event is returned without new writes', async () => {
    const h = makeHarness(
      seed({
        extra: {
          events: [
            { id: 'evt-other-return', tenantId: TENANT, eventType: 'return_credit', sourceType: 'return', sourceId: OTHER_RETURN_ID },
            { id: 'evt-other-tenant', tenantId: OTHER_TENANT, eventType: 'return_credit', sourceType: 'return', sourceId: RETURN_ID },
            { id: 'evt-existing', tenantId: TENANT, eventType: 'return_credit', sourceType: 'return', sourceId: RETURN_ID },
          ],
        },
      }),
    );
    const res = await credit(h, undefined, 'another-key-1');
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 3, eventId: 'evt-existing' });
    expect(h.tx.finBalanceEntry.update).not.toHaveBeenCalled();
    expect(h.tx.returnRequest.update).not.toHaveBeenCalled();
    expect(h.audit.rememberEvent).not.toHaveBeenCalled();
  });

  it('ignores credit events of other returns or tenants', async () => {
    const h = makeHarness(
      seed({
        extra: {
          events: [
            { id: 'evt-other-return', tenantId: TENANT, eventType: 'return_credit', sourceType: 'return', sourceId: OTHER_RETURN_ID },
            { id: 'evt-other-tenant', tenantId: OTHER_TENANT, eventType: 'return_credit', sourceType: 'return', sourceId: RETURN_ID },
            { id: 'evt-settled', tenantId: TENANT, eventType: 'settled', sourceType: 'return', sourceId: RETURN_ID },
          ],
        },
      }),
    );
    const res = await credit(h);
    expect(res.revision).toBe(4);
    expect(h.entry().revision).toBe(4);
  });

  it.each(['requested', 'credited', 'rejected'])('requires the return to be received (status %s)', async (status) => {
    const h = makeHarness(seed({ ret: { status } }));
    await expect(credit(h)).rejects.toThrow(ConflictException);
    noWrites(h);
  });

  it('refuses a return in another currency than the receivable', async () => {
    const h = makeHarness(seed({ ret: { currencyCode: 'EUR', totalAmount: 'EUR 10.00' } }));
    await expect(credit(h)).rejects.toThrow(ConflictException);
    noWrites(h);
  });

  it('refuses a credit larger than the open receivable', async () => {
    const h = makeHarness(seed({ ret: { totalAmount: 'USD 40.01' } }));
    await expect(credit(h)).rejects.toThrow(ConflictException);
    noWrites(h);
    expect(ret(h).status).toBe('received');
  });

  it.each([
    ['no amount', null],
    ['zero amount', 'USD 0.00'],
  ])('refuses a return with %s', async (_l, totalAmount) => {
    const h = makeHarness(seed({ ret: { totalAmount } }));
    await expect(credit(h)).rejects.toThrow(ConflictException);
    noWrites(h);
  });

  it('refuses a malformed return amount', async () => {
    const h = makeHarness(seed({ ret: { totalAmount: 'USD 1.234' } }));
    await expect(credit(h)).rejects.toThrow(BadRequestException);
    noWrites(h);
  });

  it('reports a return of another tenant as not found', async () => {
    const h = makeHarness(seed({ ret: { tenantId: OTHER_TENANT, id: RETURN_ID, returnNo: 'X' } }));
    // both return rows now belong to the other tenant
    await expect(credit(h)).rejects.toThrow(NotFoundException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reports a return that disappears before the transaction as not found', async () => {
    const h = makeHarness(seed());
    h.tx.returnRequest.findFirst.mockResolvedValueOnce(null);
    await expect(credit(h)).rejects.toThrow(NotFoundException);
    noWrites(h);
  });

  it('requires a receivable of the originating sales order', async () => {
    const h = makeHarness(
      seed({ extra: { entries: [decoyEntry({ sourceSalesOrderId: ORDER_ID }), entryRow({ kind: 'payable', sourceSalesOrderId: ORDER_ID })] } }),
    );
    await expect(credit(h)).rejects.toThrow(ConflictException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('validates the return id, database and actor before reading', async () => {
    await expect(
      makeHarness(seed()).service.applyReturnCredit('ret-1', actor, KEY),
    ).rejects.toThrow(/returnId/);
    const offline = makeHarness({ ...seed(), connectionEnabled: false });
    await expect(credit(offline)).rejects.toThrow(ConflictException);
    expect(offline.prisma.returnRequest.findFirst).not.toHaveBeenCalled();
    const foreign = makeHarness({ ...seed(), activeTenant: OTHER_TENANT });
    await expect(credit(foreign)).rejects.toThrow(ForbiddenException);
  });
});

// ---------------------------------------------------------------------------
// recordFiscalDocument
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.recordFiscalDocument', () => {
  const fiscal = (over: Row = {}): Row => ({
    id: FISCAL_ID,
    tenantId: TENANT,
    status: 'issued',
    entityType: 'sales_order',
    entityId: ORDER_ID,
    docType: 'invoice',
    docNo: 'INV-77',
    totalAmount: D('15.00'),
    currencyCode: 'USD',
    ...over,
  });
  const seed = (over: { doc?: Row; entry?: Row; extra?: Partial<Seed> } = {}): Seed => ({
    entries: [
      decoyEntry({ sourceSalesOrderId: ORDER_ID }),
      entryRow({ id: '12121212-1212-4212-8212-121212121212', kind: 'payable', sourceSalesOrderId: ORDER_ID }),
      entryRow({ sourceSalesOrderId: ORDER_ID, ...over.entry }),
    ],
    fiscalDocuments: [
      fiscal({ tenantId: OTHER_TENANT, entityId: OTHER_ORDER_ID, docNo: 'DECOY' }),
      fiscal(over.doc),
    ],
    salesOrders: [
      { id: OTHER_ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' },
      { id: ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' },
    ],
    ...over.extra,
  });
  const record = (h: Harness) => h.service.recordFiscalDocument(FISCAL_ID, actor);

  it('links an invoice to the receivable without moving money', async () => {
    const h = makeHarness(seed());
    const res = await record(h);
    expect(h.store.events).toHaveLength(1);
    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 3, eventIds: [event.id] });
    expect(event).toMatchObject({
      balanceEntryId: ENTRY_ID,
      operationId: null,
      eventType: 'invoice_linked',
      sourceType: 'fiscal_document',
      sourceId: FISCAL_ID,
      sourceFiscalDocumentId: FISCAL_ID,
      detailJson: { docNo: 'INV-77', docType: 'invoice', totalAmount: '15.00' },
    });
    expect(fx(event.signedAmount)).toBe('0.00');
    expect(fx(event.openAmountAfter)).toBe('40.00');
    expect(h.tx.finBalanceEntry.update).not.toHaveBeenCalled();
    expect(h.auditCall('balance.invoice_linked')![0].detail).toMatchObject({
      fiscalDocumentId: FISCAL_ID,
      documentNo: 'INV-77',
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledWith({
      id: 'audit-1',
      action: 'balance.invoice_linked',
    });
    expect(h.store.locks).toEqual([
      `finance-fiscal-document:${TENANT}:${FISCAL_ID}`,
      `finance-sales-order:${TENANT}:${ORDER_ID}`,
    ]);
  });

  it('treats a tax invoice as an invoice', async () => {
    const h = makeHarness(seed({ doc: { docType: 'tax_invoice' } }));
    await record(h);
    expect(h.store.events.map((e) => e.eventType)).toEqual(['invoice_linked']);
  });

  it('does not link the same invoice twice', async () => {
    const h = makeHarness(
      seed({
        extra: {
          events: [
            { id: 'evt-other-doc', tenantId: TENANT, eventType: 'invoice_linked', sourceType: 'fiscal_document', sourceId: OTHER_DOC_ID },
            { id: 'evt-invoice', tenantId: TENANT, eventType: 'invoice_linked', sourceType: 'fiscal_document', sourceId: FISCAL_ID },
          ],
        },
      }),
    );
    const res = await record(h);
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 3, eventIds: ['evt-invoice'] });
    expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
    expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('applies a receipt: open amount down, paid, next revision', async () => {
    const h = makeHarness(seed({ doc: { docType: 'receipt', docNo: 'RC-5' } }));
    const res = await record(h);
    const row = h.entry();
    expect(row.amount).toBe('25.00');
    expect(fx(row.openAmount)).toBe('25.00');
    expect(fx(row.settledAmount)).toBe('75.00');
    expect(row).toMatchObject({
      status: 'scheduled',
      reconciliationState: 'open',
      resolutionOutcome: 'paid',
      resolutionReason: 'customer_payment_received',
      revision: 4,
    });
    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventIds: [event.id] });
    expect(event).toMatchObject({
      eventType: 'settled',
      operationId: null,
      sourceType: 'fiscal_document',
      sourceId: FISCAL_ID,
      sourceFiscalDocumentId: FISCAL_ID,
      detailJson: {
        docNo: 'RC-5',
        docType: 'receipt',
        previousOpenAmount: '40.00',
        receiptAmount: '15.00',
      },
    });
    expect(fx(event.signedAmount)).toBe('-15.00');
    expect(fx(event.openAmountAfter)).toBe('25.00');
    expect(h.auditCall('balance.receipt_applied')![0].detail).toMatchObject({
      fiscalDocumentId: FISCAL_ID,
      documentNo: 'RC-5',
      receiptAmount: '15.00',
      openAmountAfter: '25.00',
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('a receipt for the full open amount settles and resolves the receivable', async () => {
    const h = makeHarness(seed({ doc: { docType: 'receipt', totalAmount: D('40.00') } }));
    await record(h);
    expect(h.entry()).toMatchObject({ status: 'settled', reconciliationState: 'resolved' });
  });

  it('a tax invoice-receipt links the invoice and applies the payment', async () => {
    const h = makeHarness(seed({ doc: { docType: 'tax_invoice_receipt' } }));
    const res = await record(h);
    expect(h.store.events.map((e) => e.eventType)).toEqual(['invoice_linked', 'settled']);
    expect(res.eventIds).toEqual(h.store.events.map((e) => e.id));
    expect(res.revision).toBe(4);
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(2);
  });

  it('does not apply the same receipt twice', async () => {
    const h = makeHarness(
      seed({
        doc: { docType: 'receipt' },
        extra: {
          events: [
            { id: 'evt-invoice', tenantId: TENANT, eventType: 'invoice_linked', sourceType: 'fiscal_document', sourceId: FISCAL_ID },
            { id: 'evt-receipt', tenantId: TENANT, eventType: 'settled', sourceType: 'fiscal_document', sourceId: FISCAL_ID },
          ],
        },
      }),
    );
    const res = await record(h);
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 3, eventIds: ['evt-receipt'] });
    expect(h.tx.finBalanceEntry.update).not.toHaveBeenCalled();
  });

  it('records nothing for a document type that is neither invoice nor receipt', async () => {
    const h = makeHarness(seed({ doc: { docType: 'credit_note' } }));
    const res = await record(h);
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 3, eventIds: [] });
    expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
  });

  it('refuses a receipt in another currency', async () => {
    const h = makeHarness(seed({ doc: { docType: 'receipt', currencyCode: 'EUR' } }));
    await expect(record(h)).rejects.toThrow(ConflictException);
    noWrites(h);
  });

  it.each([
    ['zero', '0.00'],
    ['above the open amount', '40.01'],
  ])('refuses a receipt amount %s', async (_l, amount) => {
    const h = makeHarness(seed({ doc: { docType: 'receipt', totalAmount: D(amount) } }));
    await expect(record(h)).rejects.toThrow(BadRequestException);
    noWrites(h);
  });

  it.each([
    ['not issued', { status: 'draft' }],
    ['of another tenant', { tenantId: OTHER_TENANT }],
  ])('reports a fiscal document %s as not found', async (_l, doc) => {
    const h = makeHarness(seed({ doc }));
    await expect(record(h)).rejects.toThrow(NotFoundException);
    expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
  });

  it.each([
    ['linked to another entity type', { entityType: 'purchase_order' }],
    ['without an entity id', { entityId: null }],
  ])('refuses a fiscal document %s', async (_l, doc) => {
    const h = makeHarness(seed({ doc }));
    await expect(record(h)).rejects.toThrow(ConflictException);
    expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
  });

  it('requires the source sales order of this tenant', async () => {
    const h = makeHarness(
      seed({ extra: { salesOrders: [{ id: OTHER_ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' }, { id: ORDER_ID, tenantId: OTHER_TENANT, origin: 'manual', status: 'confirmed' }] } }),
    );
    await expect(record(h)).rejects.toThrow(NotFoundException);
  });

  it('refuses a historical source sales order', async () => {
    const h = makeHarness(
      seed({ extra: { salesOrders: [{ id: OTHER_ORDER_ID, tenantId: TENANT, origin: 'manual', status: 'confirmed' }, { id: ORDER_ID, tenantId: TENANT, origin: 'external_history', status: 'historical_executed' }] } }),
    );
    await expect(record(h)).rejects.toThrow(ConflictException);
    expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
  });

  it('requires the receivable of the source order', async () => {
    const h = makeHarness(
      seed({ extra: { entries: [decoyEntry({ sourceSalesOrderId: ORDER_ID }), entryRow({ kind: 'payable', sourceSalesOrderId: ORDER_ID })] } }),
    );
    await expect(record(h)).rejects.toThrow(ConflictException);
    expect(h.tx.finBalanceEvent.create).not.toHaveBeenCalled();
  });

  it('refuses to touch a cancelled receivable', async () => {
    const h = makeHarness(seed({ entry: { status: 'cancelled' }, doc: { docType: 'receipt' } }));
    await expect(record(h)).rejects.toThrow(ConflictException);
    noWrites(h);
  });

  it('validates the id, database and actor first', async () => {
    await expect(
      makeHarness(seed()).service.recordFiscalDocument('fd-1', actor),
    ).rejects.toThrow(/fiscalDocumentId/);
    const offline = makeHarness({ ...seed(), connectionEnabled: false });
    await expect(record(offline)).rejects.toThrow(ConflictException);
    expect(offline.prisma.$transaction).not.toHaveBeenCalled();
    await expect(
      record(makeHarness({ ...seed(), activeTenant: OTHER_TENANT })),
    ).rejects.toThrow(ForbiddenException);
  });
});

// ---------------------------------------------------------------------------
// discrepancies
// ---------------------------------------------------------------------------
describe('FinanceLedgerService.openDiscrepancy', () => {
  const open = (h: Harness, input: Row) =>
    h.service.openDiscrepancy(
      ENTRY_ID,
      { discrepancyType: 'amount', description: 'Paid 39 not 40', owner: 'Boris', ...input } as never,
      actor,
      KEY,
    );

  it('opens a discrepancy, puts the entry in evidence pending and records it', async () => {
    const h = makeHarness();
    const res = await open(h, { description: '  Paid 39 not 40 ', owner: ' Boris ' });

    expect(h.store.discrepancies).toHaveLength(1);
    const d = h.store.discrepancies[0];
    expect(d).toMatchObject({
      id: res.discrepancyId,
      tenantId: TENANT,
      balanceEntryId: ENTRY_ID,
      openedOperationId: h.store.operations[0].id,
      discrepancyType: 'amount',
      description: 'Paid 39 not 40',
      owner: 'Boris',
      openedByUserId: actor.id,
      openedByName: 'Anna Accountant',
    });
    expect(d.id).toMatch(UUID_RE);
    expect(d.updatedAt).toBeInstanceOf(Date);
    expect(h.entry()).toMatchObject({ reconciliationState: 'evidence_pending', revision: 4 });

    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id, discrepancyId: d.id });
    expect(event).toMatchObject({
      eventType: 'discrepancy_opened',
      sourceType: 'balance_discrepancy',
      sourceId: d.id,
      detailJson: { discrepancyType: 'amount', description: 'Paid 39 not 40', owner: 'Boris' },
    });
    expect(fx(event.openAmountAfter)).toBe('40.00');
    expect(h.store.operations[0].kind).toBe('discrepancy_opened');
    expect(h.auditCall('balance.discrepancy_opened')![0].detail).toMatchObject({
      discrepancyId: d.id,
      discrepancyType: 'amount',
      owner: 'Boris',
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it.each(['amount', 'currency', 'payment_evidence', 'document', 'counterparty', 'other'])(
    'accepts discrepancy type %s',
    async (discrepancyType) => {
      const h = makeHarness();
      await open(h, { discrepancyType });
      expect(h.store.discrepancies[0].discrepancyType).toBe(discrepancyType);
    },
  );

  it.each(['fraud', '', undefined])('rejects discrepancy type %p', async (discrepancyType) => {
    const h = makeHarness();
    await expect(open(h, { discrepancyType })).rejects.toThrow(BadRequestException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['description', { description: '  ' }],
    ['owner', { owner: undefined }],
  ])('requires %s', async (field, input) => {
    const h = makeHarness();
    await expect(open(h, input)).rejects.toThrow(new RegExp(field));
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('FinanceLedgerService.resolveDiscrepancy', () => {
  const evidence = (over: Row = {}) => ({
    id: DOC_ID,
    tenantId: TENANT,
    entityType: 'balance_entry',
    entityId: ENTRY_ID,
    documentNo: 'PAY-500',
    title: 'Bank confirmation',
    ...over,
  });
  const disc = (over: Row = {}): Row => ({
    id: DISC_ID,
    tenantId: TENANT,
    balanceEntryId: ENTRY_ID,
    status: 'open',
    revision: 1,
    ...over,
  });
  const resolve = (h: Harness, input: Row = {}, id = DISC_ID) =>
    h.service.resolveDiscrepancy(
      ENTRY_ID,
      id,
      { resolution: 'Bank statement confirms 40', evidenceDocumentId: DOC_ID, ...input } as never,
      actor,
      KEY,
    );
  const harness = (discrepancies: Row[], entry: Row = {}) =>
    makeHarness({
      entries: [decoyEntry(), entryRow({ reconciliationState: 'evidence_pending', ...entry })],
      discrepancies,
      documents: [evidence({ id: OTHER_DOC_ID, tenantId: OTHER_TENANT }), evidence()],
    });
  const stored = (h: Harness) => h.store.discrepancies.find((d) => d.id === DISC_ID && d.tenantId === TENANT)!;

  it('resolves the discrepancy with evidence and reopens the entry for settlement', async () => {
    const h = harness([
      disc({ id: OTHER_DISC_ID, balanceEntryId: OTHER_ENTRY_ID }),
      disc({ id: '66666666-6666-4666-8666-777777777777', tenantId: OTHER_TENANT }),
      disc({ id: '66666666-6666-4666-8666-888888888888', status: 'resolved' }),
      disc(),
    ]);
    const res = await resolve(h, { resolution: '  Bank statement confirms 40  ' });

    expect(stored(h)).toMatchObject({
      status: 'resolved',
      resolution: 'Bank statement confirms 40',
      evidenceDocumentId: DOC_ID,
      evidenceDocumentNo: 'PAY-500',
      resolvedOperationId: h.store.operations[0].id,
      resolvedByUserId: actor.id,
      resolvedByName: 'Anna Accountant',
      revision: 2,
    });
    expect(stored(h).resolvedAt).toBeInstanceOf(Date);
    expect(h.entry()).toMatchObject({ reconciliationState: 'open', revision: 4 });

    const event = h.store.events[0];
    expect(res).toEqual({ entryId: ENTRY_ID, revision: 4, eventId: event.id, discrepancyId: DISC_ID });
    expect(event).toMatchObject({
      eventType: 'discrepancy_resolved',
      sourceType: 'balance_discrepancy',
      sourceId: DISC_ID,
      evidenceDocumentId: DOC_ID,
      evidenceDocumentNo: 'PAY-500',
      detailJson: { resolution: 'Bank statement confirms 40', remainingOpenDiscrepancies: 0 },
    });
    expect(fx(event.openAmountAfter)).toBe('40.00');
    expect(h.store.operations[0]).toMatchObject({
      kind: 'discrepancy_resolved',
      requestHash: sha(
        stableStringify({
          discrepancyId: DISC_ID,
          resolution: '  Bank statement confirms 40  ',
          evidenceDocumentId: DOC_ID,
        }),
      ),
    });
    expect(h.store.locks).toContain(`finance-discrepancy:${TENANT}:${DISC_ID}`);
    expect(h.auditCall('balance.discrepancy_resolved')![0].detail).toMatchObject({
      discrepancyId: DISC_ID,
      evidenceDocumentId: DOC_ID,
      resolution: 'Bank statement confirms 40',
    });
    expect(h.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('keeps the entry evidence pending while another discrepancy on it is open', async () => {
    const h = harness([disc(), disc({ id: OTHER_DISC_ID })]);
    await resolve(h);
    expect(h.entry().reconciliationState).toBe('evidence_pending');
    expect(h.store.events[0].detailJson.remainingOpenDiscrepancies).toBe(1);
  });

  it('marks a fully settled entry resolved once its last discrepancy is closed', async () => {
    const h = harness([disc()], { status: 'settled', amount: '0.00', openAmount: D('0.00') });
    await resolve(h);
    expect(h.entry().reconciliationState).toBe('resolved');
  });

  it('reports a discrepancy of another entry as not found', async () => {
    const h = harness([disc({ balanceEntryId: OTHER_ENTRY_ID })]);
    await expect(resolve(h)).rejects.toThrow(NotFoundException);
    noWrites(h);
  });

  it('refuses to resolve an already resolved discrepancy', async () => {
    const h = harness([disc({ status: 'resolved' })]);
    await expect(resolve(h)).rejects.toThrow(ConflictException);
    noWrites(h);
  });

  it('rejects a stale discrepancy revision and accepts the current one', async () => {
    const stale = harness([disc({ revision: 2 })]);
    await expect(resolve(stale, { expectedDiscrepancyRevision: 1 })).rejects.toThrow(
      ConflictException,
    );
    noWrites(stale);

    const fresh = harness([disc({ revision: 2 })]);
    await expect(resolve(fresh, { expectedDiscrepancyRevision: 2 })).resolves.toMatchObject({
      revision: 4,
    });
  });

  it('requires evidence attached to this balance entry', async () => {
    const h = harness([disc()]);
    h.store.documents.splice(0, 2, evidence({ entityId: OTHER_ENTRY_ID }));
    await expect(resolve(h)).rejects.toThrow(BadRequestException);
    noWrites(h);
    expect(stored(h).status).toBe('open');
  });

  it('validates the discrepancy id and resolution text before the transaction', async () => {
    const h = harness([disc()]);
    await expect(resolve(h, {}, 'disc-1')).rejects.toThrow(/discrepancyId/);
    await expect(resolve(h, { resolution: '   ' })).rejects.toThrow(/resolution/);
    await expect(resolve(h, { resolution: 5 })).rejects.toThrow(BadRequestException);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });
});
