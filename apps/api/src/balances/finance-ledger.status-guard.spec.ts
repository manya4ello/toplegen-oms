import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FinanceLedgerService } from './finance-ledger.service';
import type { AuthUser } from '../auth/auth.types';

// Risk С-24: a payment entry can be closed (status "settled") only when it is
// fully paid, and a paid-up entry cannot be pushed back to an open status.
// Unit level: the Prisma transaction is faked, no database needed.

const tenantId = 'default';
const entryId = '22222222-2222-4222-8222-222222222222';
const actor = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId,
  login: 'accountant',
  displayName: 'Accountant',
  permissions: [],
} as unknown as AuthUser;

function makeHarness(entry: { status: string; openAmount: string }) {
  const row = {
    id: entryId,
    tenantId,
    companyId: 'c1',
    companyName: 'Acme',
    referenceType: 'sales_order',
    referenceNo: 'SO-1',
    currencyCode: 'USD',
    amount: entry.openAmount,
    originalAmount: new Prisma.Decimal('100.00'),
    openAmount: new Prisma.Decimal(entry.openAmount),
    settledAmount: new Prisma.Decimal('0'),
    revision: 3,
    dueDate: '2026-12-01',
    status: entry.status,
    note: '',
    sourceSalesOrderId: null,
  };
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    finBalanceOperation: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    finBalanceEntry: {
      findFirst: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockResolvedValue({}),
    },
    finBalanceEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn((handler: (t: typeof tx) => unknown) => handler(tx)),
  };
  const audit = {
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
  };
  const service = new FinanceLedgerService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
    audit as never,
  );
  const setStatus = (status: string) =>
    service.updateStatus(
      entryId,
      { status } as never,
      actor,
      'status-key-0001',
    );
  return { service, tx, setStatus };
}

describe('finance ledger status guard', () => {
  it('refuses to mark an entry settled while an amount is still open', async () => {
    const { tx, setStatus } = makeHarness({
      status: 'current',
      openAmount: '40.00',
    });

    await expect(setStatus('settled')).rejects.toThrow(ConflictException);
    expect(tx.finBalanceEntry.update).not.toHaveBeenCalled();
  });

  it('refuses to reopen a fully paid entry with a non-settled status', async () => {
    const { tx, setStatus } = makeHarness({
      status: 'settled',
      openAmount: '0.00',
    });

    await expect(setStatus('overdue')).rejects.toThrow(ConflictException);
    expect(tx.finBalanceEntry.update).not.toHaveBeenCalled();
  });

  it('rejects a status outside the known set', async () => {
    const { setStatus } = makeHarness({
      status: 'current',
      openAmount: '40.00',
    });

    await expect(setStatus('closed')).rejects.toThrow(BadRequestException);
  });

  it('settles a fully paid entry and moves an open one between open statuses', async () => {
    const paid = makeHarness({ status: 'current', openAmount: '0.00' });
    await paid.setStatus('settled');
    expect(paid.tx.finBalanceEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'settled' }),
      }),
    );

    const open = makeHarness({ status: 'overdue', openAmount: '40.00' });
    await open.setStatus('current');
    expect(open.tx.finBalanceEntry.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'current' }),
      }),
    );
  });
});
