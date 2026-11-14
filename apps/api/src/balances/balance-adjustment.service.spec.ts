import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { BalanceAdjustmentService } from './balance-adjustment.service';

const COMPANY_ID = '22222222-2222-4222-8222-222222222222';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-1',
  login: 'finance@example.test',
  displayName: 'Finance',
  roles: ['director'],
  permissions: ['balances.read', 'balances.write'],
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: 'tenant-1',
    companyId: COMPANY_ID,
    companyName: 'NBX',
    direction: 'reduces_receivable',
    currencyCode: 'USD',
    amount: new Prisma.Decimal('16.66'),
    documentDate: '2026-03-31',
    documentRef: 'Q1 reconciliation act',
    reason: 'Write-off agreed in the Q1 KESTREL-NBX reconciliation act',
    status: 'recorded',
    voidedAt: null,
    voidedByUserId: null,
    voidedByName: null,
    voidReason: null,
    createdByUserId: actor.id,
    createdByName: actor.displayName,
    operationKeyHash: 'operation-hash',
    requestHash: 'request-hash',
    createdAt: new Date('2026-09-03T09:00:00.000Z'),
    updatedAt: new Date('2026-09-03T09:00:00.000Z'),
    ...overrides,
  };
}

function makeService(options: { rows?: Record<string, unknown>[] } = {}) {
  let stored: Record<string, unknown> | null = null;
  const create = jest.fn().mockImplementation(({ data }) => {
    stored = {
      ...row(),
      ...data,
      createdAt: new Date('2026-09-03T09:00:00.000Z'),
      updatedAt: new Date('2026-09-03T09:00:00.000Z'),
    };
    return stored;
  });
  const update = jest.fn().mockImplementation(({ data }) => {
    stored = { ...(stored ?? row()), ...data };
    return stored;
  });
  const tx = {
    finBalanceAdjustment: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockImplementation(() => stored ?? row()),
      create,
      update,
    },
    crmCompany: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: COMPANY_ID, displayName: 'NBX' }),
    },
  };
  const prisma = {
    connectionEnabled: true,
    finBalanceAdjustment: {
      findMany: jest.fn().mockResolvedValue(options.rows ?? []),
    },
    $transaction: jest.fn().mockImplementation((cb) => cb(tx)),
  };
  const audit = {
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
  };
  const service = new BalanceAdjustmentService(
    prisma as never,
    { getTenantId: () => 'tenant-1' } as never,
    audit as never,
    new IdempotencyService({ connectionEnabled: false } as never),
  );
  return { service, prisma, tx, audit, create, update, seed: (v: Record<string, unknown>) => { stored = v; } };
}

describe('FEAT-135 recording a reconciliation-act correction', () => {
  it('records the write-off the act produced without inventing a trade', async () => {
    const { service, create, audit } = makeService();

    const item = await service.create(
      {
        companyId: COMPANY_ID,
        direction: 'reduces_receivable',
        currencyCode: 'usd',
        amount: 16.66,
        documentDate: '2026-03-31',
        documentRef: '  Q1 reconciliation act  ',
        reason: '  Write-off agreed in the Q1 KESTREL-NBX reconciliation act  ',
      },
      actor,
      'adjustment-q1-nbx',
    );

    expect(item).toMatchObject({
      companyName: 'NBX',
      direction: 'reduces_receivable',
      currencyCode: 'USD',
      amount: '16.66',
      documentDate: '2026-03-31',
      documentRef: 'Q1 reconciliation act',
      status: 'recorded',
    });
    expect(create).toHaveBeenCalledTimes(1);

    const event = audit.recordEventDurably.mock.calls[0]![0];
    expect(event.action).toBe('balances.adjustment_recorded');
    // The audit must say plainly that nothing moved, so a later reader is not
    // left guessing whether this touched the balance.
    expect(event.detail).toMatchObject({
      amount: '16.66',
      sideEffects: 'none: reported beside the balance, roll-up unchanged',
    });
  });

  it('replays the stored correction when the same key repeats the same input', async () => {
    const { service, tx, create } = makeService();
    const input = {
      companyId: COMPANY_ID,
      direction: 'reduces_receivable' as const,
      currencyCode: 'USD',
      amount: 16.66,
      documentDate: '2026-03-31',
      reason: 'Write-off agreed in the Q1 act',
    };

    // First call records it and reveals the request hash the service computed.
    const first = await service.create(input, actor, 'adjustment-q1-nbx');
    const storedHash = create.mock.calls[0]![0].data.requestHash as string;

    // A repeat under the same key finds that same row and returns it unchanged.
    tx.finBalanceAdjustment.findUnique.mockResolvedValue(
      row({ id: first.id, requestHash: storedHash }),
    );
    const replay = await service.create(input, actor, 'adjustment-q1-nbx');

    expect(replay.id).toBe(first.id);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('refuses a different correction submitted under an already-used key', async () => {
    const { service, tx, create } = makeService();
    tx.finBalanceAdjustment.findUnique.mockResolvedValue(
      row({ requestHash: 'hash-of-a-different-payload' }),
    );

    await expect(
      service.create(
        {
          companyId: COMPANY_ID,
          direction: 'reduces_receivable',
          currencyCode: 'USD',
          amount: 99.99,
          documentDate: '2026-03-31',
          reason: 'A completely different write-off',
        },
        actor,
        'adjustment-q1-nbx',
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses a correction with no stated reason', async () => {
    const { service } = makeService();

    await expect(
      service.create(
        {
          companyId: COMPANY_ID,
          direction: 'reduces_receivable',
          currencyCode: 'USD',
          amount: 16.66,
          documentDate: '2026-03-31',
          reason: 'ok',
        },
        actor,
        'adjustment-short-reason',
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a non-positive amount and a malformed date', async () => {
    const { service } = makeService();
    const base = {
      companyId: COMPANY_ID,
      direction: 'reduces_receivable' as const,
      currencyCode: 'USD',
      documentDate: '2026-03-31',
      reason: 'Write-off agreed in the Q1 act',
    };

    await expect(
      service.create({ ...base, amount: 0 }, actor, 'k1'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.create({ ...base, amount: -5 }, actor, 'k2'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.create(
        { ...base, amount: 16.66, documentDate: '31.03.2026' },
        actor,
        'k3',
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('requires an idempotency key', async () => {
    const { service } = makeService();

    await expect(
      service.create(
        {
          companyId: COMPANY_ID,
          direction: 'reduces_receivable',
          currencyCode: 'USD',
          amount: 16.66,
          documentDate: '2026-03-31',
          reason: 'Write-off agreed in the Q1 act',
        },
        actor,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('FEAT-135 corrections are reported beside the balance', () => {
  it('totals live corrections per currency and per direction', async () => {
    const { service } = makeService({
      rows: [
        row(),
        row({
          id: 'b',
          direction: 'reduces_payable',
          amount: new Prisma.Decimal('40.00'),
        }),
        row({
          id: 'c',
          currencyCode: 'EUR',
          amount: new Prisma.Decimal('12.50'),
        }),
      ],
    });

    const result = await service.list();

    expect(result.totals).toEqual([
      { currencyCode: 'EUR', reducesReceivable: '12.50', reducesPayable: '0.00' },
      { currencyCode: 'USD', reducesReceivable: '16.66', reducesPayable: '40.00' },
    ]);
  });

  it('stops counting a correction once it is voided', async () => {
    const { service } = makeService({
      rows: [
        row(),
        row({ id: 'b', status: 'voided', amount: new Prisma.Decimal('99.00') }),
      ],
    });

    const result = await service.list();

    expect(result.items).toHaveLength(2);
    expect(result.totals).toEqual([
      { currencyCode: 'USD', reducesReceivable: '16.66', reducesPayable: '0.00' },
    ]);
  });

  it('voids a mistaken correction with a reason and keeps it as evidence', async () => {
    const { service, seed, audit } = makeService();
    seed(row());

    const voided = await service.void(
      '33333333-3333-4333-8333-333333333333',
      { reason: 'Recorded against the wrong counterparty' },
      actor,
      'void-adjustment-1',
    );

    expect(voided).toMatchObject({
      status: 'voided',
      voidReason: 'Recorded against the wrong counterparty',
      voidedByName: 'Finance',
      // The original figures survive: a voided correction is still evidence.
      amount: '16.66',
      reason: 'Write-off agreed in the Q1 KESTREL-NBX reconciliation act',
    });
    expect(audit.recordEventDurably.mock.calls[0]![0].action).toBe(
      'balances.adjustment_voided',
    );
  });

  it('treats voiding an already-voided correction as a no-op', async () => {
    const { service, update, seed } = makeService();
    seed(row({ status: 'voided', voidReason: 'Already handled' }));

    const result = await service.void(
      '33333333-3333-4333-8333-333333333333',
      { reason: 'Already handled' },
      actor,
      'void-adjustment-again',
    );

    expect(result.status).toBe('voided');
    expect(update).not.toHaveBeenCalled();
  });

  it('requires a void reason of at least five characters', async () => {
    const { service, seed } = makeService();
    seed(row());

    await expect(
      service.void(
        '33333333-3333-4333-8333-333333333333',
        { reason: 'no' },
        actor,
        'void-short',
      ),
    ).rejects.toMatchObject({ status: 400 });
    // The boundary itself: four characters (after trimming) are refused, five are accepted.
    await expect(
      service.void('33333333-3333-4333-8333-333333333333', { reason: '  four  ' }, actor, 'void-four'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.void('33333333-3333-4333-8333-333333333333', { reason: 'fifth' }, actor, 'void-five'),
    ).resolves.toMatchObject({ status: 'voided' });
  });
});
