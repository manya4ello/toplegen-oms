import { RfqsService } from './rfqs.service';
import { cloneDefaultRfqs } from './rfqs.seed';
import { normalizeRfqAppendCommand } from './rfq-append-lines';
import type { AuthUser } from '../auth/auth.types';

const id = 'aaaaaaaa-1111-4111-8111-111111111111';
const actor = { id: 'actor', login: 'operator', tenantId: 'tenant', displayName: 'Operator' } as AuthUser;
const command = { expectedLineCount: 1, lines: [{ requestedText: 'Added drill', quantity: 2.5, uom: 'pcs' }] };
function harness(database = false) {
  const rfq = cloneDefaultRfqs()[0]!;
  rfq.rfq.id = id; rfq.rfq.status = 'quoted'; rfq.lines = rfq.lines.slice(0, 1); rfq.rfq.linesCount = 1;
  const original = structuredClone(rfq.lines);
  const saved = { status: 'quoted', lines: rfq.lines.map((line, index) => ({ ...line, lineNo: index + 1, uomCode: line.uom, targetPrice: null, requestedDueDate: null })) };
  const prisma = { connectionEnabled: database, $transaction: jest.fn(), $queryRaw: jest.fn(),
    salesRfq: { findFirst: jest.fn().mockResolvedValue(saved), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    salesRfqLine: { createMany: jest.fn().mockImplementation(async ({ data }) => { saved.lines.push(...data); }) } };
  prisma.$transaction.mockImplementation(async fn => fn(prisma));
  const audit = { recordEvent: jest.fn(), recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit' }), rememberEvent: jest.fn() };
  const service = new RfqsService({} as never, prisma as never, audit as never, {} as never, { getTenantId: () => 'tenant' } as never, {} as never);
  (service as unknown as { rfqsByTenant: Map<string, Promise<typeof rfq[]>> }).rfqsByTenant.set('tenant', Promise.resolve([rfq]));
  return { service, rfq, original, prisma, audit, saved };
}

describe('append saved RFQ lines', () => {
  it.each([false, true])('preserves existing rows and quotations; replay is once (DB=%s)', async db => {
    const h = harness(db); const quotations = structuredClone(h.rfq.linkedQuotations);
    await h.service.appendLines(id, command, actor, 'operation');
    await h.service.appendLines(id, command, actor, 'operation');
    expect(h.rfq.lines).toHaveLength(2);
    expect(h.rfq.lines[0]).toEqual(h.original[0]);
    expect(h.rfq.linkedQuotations).toEqual(quotations);
    expect(h.rfq.rfq.status).toBe('quoted');
    expect(db ? h.audit.recordEventDurably : h.audit.recordEvent).toHaveBeenCalledTimes(1);
  });
  it('rejects a concurrent append based on an obsolete count', async () => {
    const h = harness();
    const results = await Promise.allSettled(['one', 'two'].map(key => h.service.appendLines(id, command, actor, key)));
    expect(results.map(item => item.status)).toEqual(['fulfilled', 'rejected']);
    expect(h.rfq.lines).toHaveLength(2);
  });
  it('does not publish lines when transaction fails and releases the queue', async () => {
    const h = harness(true);
    h.prisma.$transaction.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(h.service.appendLines(id, command, actor, 'operation')).rejects.toThrow('database unavailable');
    expect(h.rfq.lines).toEqual(h.original);
    await h.service.appendLines(id, command, actor, 'operation');
    expect(h.rfq.lines).toHaveLength(2);
  });
  it('refuses foreign tenant, missing RFQ, terminal status and total overflow', async () => {
    const h = harness();
    await expect(h.service.appendLines(id, command, { ...actor, tenantId: 'other' }, 'key')).rejects.toThrow('Tenant mismatch');
    await expect(h.service.appendLines('bbbbbbbb-1111-4111-8111-111111111111', command, actor, 'key')).rejects.toThrow('not found');
    // Every terminal status, not just converted, and the lines stay as they were.
    for (const terminal of ['converted', 'lost', 'closed', 'cancelled']) {
      h.rfq.rfq.status = terminal;
      await expect(h.service.appendLines(id, command, actor, 'key')).rejects.toThrow('closed');
      expect(h.rfq.lines).toEqual(h.original);
    }
    h.rfq.rfq.status = 'new';
    await expect(h.service.appendLines(id, { ...command, lines: Array(500).fill(command.lines[0]) }, actor, 'key')).rejects.toThrow('500');
  });
  it('reconciles a committed append after a stale process cache', async () => {
    const h = harness(true);
    await h.service.appendLines(id, command, actor, 'operation');
    h.rfq.lines = h.original;
    await h.service.appendLines(id, command, actor, 'operation');
    expect(h.rfq.lines).toHaveLength(2);
    expect(h.prisma.salesRfqLine.createMany).toHaveBeenCalledTimes(1);
  });
  it.each([0, -1, NaN, Infinity, 1.00001, 1.00000001, 1e10])('rejects invalid quantity %s', quantity => {
    expect(() => normalizeRfqAppendCommand({ ...command, lines: [{ ...command.lines[0]!, quantity }] })).toThrow();
  });
  it('validates strict fields and supports 211 additions', () => {
    expect(normalizeRfqAppendCommand({ expectedLineCount: 10, lines: Array(211).fill(command.lines[0]) }).lines).toHaveLength(211);
    expect(() => normalizeRfqAppendCommand({ ...command, lines: [{ ...command.lines[0]!, requestedText: ' ' }] })).toThrow();
    expect(() => normalizeRfqAppendCommand({ ...command, overwrite: true } as never)).toThrow();
    expect(() => normalizeRfqAppendCommand({ ...command, lines: [] })).toThrow();
  });
});
