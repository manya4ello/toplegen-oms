import type { AuthUser } from '../auth/auth.types';
import { Prisma } from '@prisma/client';
import { DirectTradeRecordService } from './direct-trade-record.service';
import { buyerNameCorrectionDetails, normalizeDirectTradeDetails } from './direct-trade-details';

const id = 'aaaaaaaa-1111-4111-8111-111111111111';
const actor = { id: 'actor', tenantId: 'tenant', login: 'operator', displayName: 'Operator' } as AuthUser;
const version = '2026-09-22T00:00:00.000Z';
const command = { expectedUpdatedAt: version, reason: 'Correct source date', details: { purchaseDate: '2025-09-22', notes: 'Corrected note' } };
function harness() {
  let row = { id, tenantId: 'tenant', recordNo: 'TRD-2024-0002', mode: 'historical_completed', status: 'recorded',
    supplierCompanyId: 'supplier', supplierCompanyName: 'Supplier', purchaseReference: 'INV-1', purchaseCurrencyCode: 'EUR', purchaseTotalAmount: 100,
    saleDate: null as Date | null, saleCurrencyCode: null as string | null, saleTotalAmount: null as Prisma.Decimal | null,
    linesJson: [{ description: 'Original', quantity: 1, uom: 'pcs' }], notes: 'Original note', purchaseDate: new Date('2024-01-01'),
    createdAt: new Date(version), updatedAt: new Date(version) };
  let auditRow: null | { detailJson: unknown } = null;
  const tx = { $executeRaw: jest.fn(), crmCompany: {
    findFirst: jest.fn(async ({ where }: { where: { id: string; tenantId: string } }) =>
      where.id === row.supplierCompanyId && where.tenantId === row.tenantId
        ? { id: row.supplierCompanyId, displayName: row.supplierCompanyName }
        : null),
  }, procDirectTradeRecord: {
    findFirst: jest.fn(async () => row), findFirstOrThrow: jest.fn(async () => row), findMany: jest.fn(async () => [row]),
    updateMany: jest.fn(async ({ data }) => { row = { ...row, ...data, updatedAt: new Date('2026-09-22T00:00:01.000Z') }; return { count: 1 }; }),
  }, authAuditEvent: { findFirst: jest.fn(async () => auditRow) } };
  const audit = { rememberEvent: jest.fn(), recordEventDurably: jest.fn(async input => { auditRow = { detailJson: input.detail }; return { id: 'audit', ...input }; }) };
  const prisma = { connectionEnabled: true, $transaction: jest.fn(async fn => fn(tx)) };
  const service = new DirectTradeRecordService(prisma as never, { getTenantId: () => 'tenant' } as never, audit as never,
    { run: async (_context: unknown, fn: () => Promise<unknown>) => ({ response: await fn() }) } as never);
  return { service, tx, audit, prisma, getRow: () => row };
}

describe('audited direct trade detail corrections', () => {
  it('preserves a long source history and rejects overflow rather than truncating it', async () => {
    const notes = 'Source history '.repeat(1500);
    const h = harness();
    expect(notes.length).toBeGreaterThan(5000);
    const result = await h.service.updateDetails(id, { ...command, details: { notes } }, actor, 'long-history');
    expect(result.notes).toBe(notes.trim());
    expect(() => normalizeDirectTradeDetails({ ...command, details: { notes: 'x'.repeat(30001) } })).toThrow();
  });
  it('audits operational arrival and stage without changing accounting state', async () => {
    const h = harness();
    const result = await h.service.updateDetails(id, { ...command, details: {
      expectedArrivalDate: '2026-11-30', trackingStage: 'client_confirmed',
    } }, actor, 'tracking');
    expect(result).toMatchObject({ expectedArrivalDate: '2026-11-30T00:00:00.000Z',
      trackingStage: 'client_confirmed', mode: 'historical_completed', status: 'recorded', purchaseTotalAmount: '100' });
    expect(h.audit.recordEventDurably.mock.calls[0]![0].detail).toMatchObject({ sideEffects: 'none',
      changes: expect.arrayContaining([{ field: 'trackingStage', before: null, after: 'client_confirmed' }]) });
    expect(() => normalizeDirectTradeDetails({ ...command, details: { trackingStage: 'paid' } })).toThrow();
    expect(() => normalizeDirectTradeDetails({ ...command, details: { expectedArrivalDate: '2026-02-30' } })).toThrow();
  });
  it('accepts only an explicit nonblank buyer name and bounds the public command to that field', () => {
    const body = { expectedUpdatedAt: version, reason: command.reason, customerCompanyName: '  Corrected buyer  ' };
    expect(normalizeDirectTradeDetails(buyerNameCorrectionDetails(body)).details).toEqual({ customerCompanyName: 'Corrected buyer' });
    for (const name of [null, '', '  ', 'x'.repeat(301), 12]) {
      expect(() => normalizeDirectTradeDetails({ ...command, details: { customerCompanyName: name } } as never)).toThrow();
    }
    for (const extra of [{ customerCompanyId: id }, { saleTotalAmount: 100 }, { notes: 'not part of this command' }]) {
      expect(() => buyerNameCorrectionDetails({ ...body, ...extra })).toThrow();
    }
  });
  it('changes date without changing number, amounts, parties or lines, with before/after audit', async () => {
    const h = harness(); const original = structuredClone(h.getRow());
    const result = await h.service.updateDetails(id, command, actor, 'operation');
    expect(result.recordNo).toBe('TRD-2024-0002');
    expect(result.purchaseDate).toBe('2025-09-22T00:00:00.000Z');
    expect(result.purchaseTotalAmount).toBe('100');
    expect(result.supplierCompanyId).toBe(original.supplierCompanyId);
    expect(result.lines).toEqual(original.linesJson);
    expect(h.audit.recordEventDurably.mock.calls[0]![0].detail.changes).toEqual(expect.arrayContaining([
      { field: 'notes', before: 'Original note', after: 'Corrected note' },
    ]));
  });
  it('recognizes commit with missing outer response and does not apply twice', async () => {
    const h = harness();
    await h.service.updateDetails(id, command, actor, 'operation');
    await h.service.updateDetails(id, command, actor, 'operation');
    expect(h.tx.procDirectTradeRecord.updateMany).toHaveBeenCalledTimes(1);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    await expect(h.service.updateDetails(id, { ...command, reason: 'Different reason' }, actor, 'operation')).rejects.toThrow('different correction');
  });
  it('completes only an empty historical sale with exact money and the same record evidence', async () => {
    const h = harness(); const original = structuredClone(h.getRow());
    const completion = { expectedUpdatedAt: version, reason: 'Complete omitted sale',
      details: { saleTotalAmount: 1, saleCurrencyCode: 'usd', saleDate: '2024-02-03' } };
    const result = await h.service.updateDetails(id, completion, actor, 'sale-completion');
    expect(result.saleTotalAmount).toBe('1');
    expect(result.saleCurrencyCode).toBe('USD');
    expect(result.saleDate).toBe('2024-02-03T00:00:00.000Z');
    expect(result.recordNo).toBe(original.recordNo);
    expect(result.purchaseTotalAmount).toBe('100');
    expect(result.lines).toEqual(original.linesJson);
    expect(h.audit.recordEventDurably.mock.calls[0]![0].detail).toEqual(expect.objectContaining({
      reason: 'Complete omitted sale', sideEffects: 'none',
      changes: expect.arrayContaining([{ field: 'saleTotalAmount', before: null, after: '1' }]),
    }));
    await h.service.updateDetails(id, completion, actor, 'sale-completion');
    expect(h.tx.procDirectTradeRecord.updateMany).toHaveBeenCalledTimes(1);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
  });
  it('rejects completion for active, filled, or incomplete historical sale facts', async () => {
    const request = { expectedUpdatedAt: version, reason: 'Complete omitted sale', details: { saleTotalAmount: '1.00' } };
    const active = harness(); active.getRow().mode = 'direct_active'; active.getRow().status = 'needs_follow_up';
    await expect(active.service.updateDetails(id, request, actor, 'active')).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SALE_COMPLETION_UNAVAILABLE' } });
    const filled = harness(); filled.getRow().saleTotalAmount = new Prisma.Decimal('5.00');
    await expect(filled.service.updateDetails(id, request, actor, 'filled')).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SALE_COMPLETION_UNAVAILABLE' } });
    const empty = harness();
    await expect(empty.service.updateDetails(id, request, actor, 'no-facts')).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SALE_FACTS_REQUIRED' } });
    empty.getRow().saleDate = new Date('2024-02-03'); empty.getRow().saleCurrencyCode = 'USD';
    await expect(empty.service.updateDetails(id, { ...request, details: { ...request.details, saleCurrencyCode: 'EUR' } }, actor, 'changed-currency')).rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_SALE_CURRENCY_LOCKED' } });
    expect(active.tx.procDirectTradeRecord.updateMany).not.toHaveBeenCalled();
    expect(filled.tx.procDirectTradeRecord.updateMany).not.toHaveBeenCalled();
    expect(empty.tx.procDirectTradeRecord.updateMany).not.toHaveBeenCalled();
  });
  it('completes a historical sale with no date when there is a currency', async () => {
    const fixture = harness();
    await expect(fixture.service.updateDetails(id, {
      expectedUpdatedAt: version, reason: 'Complete undated sale from source',
      details: { saleTotalAmount: '0.00', saleCurrencyCode: 'USD' },
    }, actor, 'undated-sale')).resolves.toMatchObject({ saleDate: null, saleTotalAmount: '0', saleCurrencyCode: 'USD' });
  });
  it('rejects foreign actor, stale versions and voided evidence', async () => {
    const h = harness();
    await expect(h.service.updateDetails(id, command, { ...actor, tenantId: 'foreign' }, 'key')).rejects.toThrow('tenant');
    await expect(h.service.updateDetails(id, { ...command, expectedUpdatedAt: '2026-01-01' }, actor, 'key')).rejects.toThrow('changed');
    h.getRow().status = 'voided';
    await expect(h.service.updateDetails(id, command, actor, 'key')).rejects.toThrow('read-only');
    expect(h.tx.procDirectTradeRecord.updateMany).not.toHaveBeenCalled();
  });
  it('allows its own invoice reference but rejects another live record', async () => {
    const h = harness();
    await h.service.updateDetails(id, { ...command, details: { purchaseReference: ' INV-1 ' } }, actor, 'key');
    const supplierLookup = { where: { id: 'supplier', tenantId: 'tenant' }, select: { id: true, displayName: true } };
    expect(h.tx.crmCompany.findFirst).toHaveBeenCalledWith(supplierLookup);
    const duplicate = harness();
    duplicate.tx.procDirectTradeRecord.findMany.mockResolvedValue([{ ...duplicate.getRow(), id: 'other' }]);
    await expect(duplicate.service.updateDetails(id, { ...command, details: { purchaseReference: 'inv-1' } }, actor, 'key')).rejects.toThrow('already recorded');
    expect(duplicate.tx.crmCompany.findFirst).toHaveBeenCalledWith(supplierLookup);
    expect(duplicate.tx.procDirectTradeRecord.updateMany).not.toHaveBeenCalled();
  });
  it.each(['recordNo', 'supplierCompanyId', 'purchaseTotalAmount', 'lines', 'mode', 'status'])('rejects forbidden field %s', field => {
    expect(() => normalizeDirectTradeDetails({ ...command, details: { [field]: 'changed' } })).toThrow();
  });
  it.each(['2026-02-30', '22/09/2026', 'invalid'])('rejects invalid date %s', purchaseDate => {
    expect(() => normalizeDirectTradeDetails({ ...command, details: { purchaseDate } })).toThrow();
  });
  it('requires a reason and permits clearing optional metadata', () => {
    expect(() => normalizeDirectTradeDetails({ ...command, reason: 'no' })).toThrow();
    expect(normalizeDirectTradeDetails({ ...command, details: { trackingRef: '' } }).details).toEqual({ trackingRef: null });
  });
  it.each([null, -1, 1.234, '1.234', '1e3', '10000000000000000.00', Number.MAX_SAFE_INTEGER])('rejects invalid sale amount %s', saleTotalAmount => {
    expect(() => normalizeDirectTradeDetails({ ...command, details: { saleTotalAmount } })).toThrow();
  });
  it('normalizes exact sale money and currency before hashing', () => {
    const normalized = normalizeDirectTradeDetails({ ...command, details: { saleTotalAmount: 1, saleCurrencyCode: ' usd ' } });
    expect(normalized.details).toEqual({ saleTotalAmount: '1.00', saleCurrencyCode: 'USD' });
    expect(() => normalizeDirectTradeDetails({ ...command, details: { saleCurrencyCode: 'USD' } })).toThrow();
  });
});
