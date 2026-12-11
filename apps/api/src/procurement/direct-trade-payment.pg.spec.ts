import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { FinanceLedgerService } from '../balances/finance-ledger.service';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { DirectTradePaymentService, type TradePaymentRequest } from './direct-trade-payment';
import { DirectTradeRecordService } from './direct-trade-record.service';

const database = process.env.TEST_POSTGRES_URL;
const describePg = database ? describe : describe.skip;
describePg('direct trade payment PostgreSQL contract', () => {
  const tenantId = randomUUID(), customer = randomUUID(), supplier = randomUUID();
  const context = { getTenantId: () => tenantId } as never;
  const actor: AuthUser = { id: randomUUID(), tenantId, displayName: 'Finance operator', login: 'finance@example.test', roles: [],
    permissions: ['balances.read', 'balances.write', 'purchase_order.read', 'purchase_order.write', 'pricing.cost.read'] };
  const input: TradePaymentRequest = { direction: 'incoming', paymentDate: '2026-10-10', amount: '24.50', currencyCode: 'EUR',
    payer: 'Example Buyer', payee: 'Example Distributor', bank: 'Example Bank', reference: 'Payment 100' };
  let db: PrismaService, service: DirectTradePaymentService, ledger: FinanceLedgerService, records: DirectTradeRecordService;
  const oldUrl = process.env.DATABASE_URL, oldConnect = process.env.DATABASE_AUTO_CONNECT;
  beforeAll(async () => {
    process.env.DATABASE_URL = database; process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context);
    await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, name: 'Trade payment test', slug: tenantId, trialEndsAt: new Date('2030-01-01'), isTestTenant: true } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: actor.login, email: actor.login, displayName: actor.displayName,
      rolesJson: [], permissionsJson: actor.permissions } });
    const audit = new AuditService(db, context, { get: () => null } as never);
    ledger = new FinanceLedgerService(db, context, audit);
    service = new DirectTradePaymentService(db, context, ledger, audit);
    records = new DirectTradeRecordService(db, context, audit, new IdempotencyService(db));
  });
  afterAll(async () => {
    if (db?.connectionEnabled) {
      await db.procDirectTradePayment.deleteMany({ where: { tenantId } });
      await db.finBalanceEvent.deleteMany({ where: { tenantId } });
      await db.finBalanceOperation.deleteMany({ where: { tenantId } });
      await db.finBalanceEntry.deleteMany({ where: { tenantId } });
      await db.procDirectTradeRecord.deleteMany({ where: { tenantId } });
      await db.attachment.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } });
      await db.authUser.deleteMany({ where: { tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
      await db.$disconnect();
    }
    if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl;
    if (oldConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldConnect;
  });
  const trade = (mode = 'direct_active') => db.procDirectTradeRecord.create({ data: { tenantId, recordNo: randomUUID(), mode,
    status: mode === 'historical_completed' ? 'recorded' : 'needs_follow_up', customerCompanyId: customer, customerCompanyName: 'Example Buyer',
    supplierCompanyId: supplier, supplierCompanyName: 'Example Supplier', saleCurrencyCode: 'EUR', saleTotalAmount: '49.00',
    purchaseCurrencyCode: 'USD', purchaseTotalAmount: '35', linesJson: [], createdByUserId: actor.id, createdByName: actor.displayName } });
  const debt = (kind = 'receivable', currencyCode = 'EUR', companyId = customer) => db.finBalanceEntry.create({ data: {
    tenantId, kind, companyId, companyName: 'Example Company', referenceType: 'invoice', referenceNo: randomUUID(),
    currencyCode, originalAmount: 49, amount: '49.00', openAmount: 49, dueDate: '2026-10-10', status: 'current', note: '',
  } });

  it('records the same request concurrently once, settles exact cents and recomputes filterable coverage after a financial correction', async () => {
    const t = await trade(), entry = await debt(), key = randomUUID();
    const request = { ...input, allocation: { entryId: entry.id, expectedRevision: 0 } };
    const [left, right] = await Promise.all([service.record(t.id, request, actor, key), service.record(t.id, request, actor, key)]);
    expect(left).toEqual(right);
    await expect(service.record(t.id, { ...request, bank: 'Other bank' }, actor, key)).rejects.toThrow('different payment');
    expect(await db.finBalanceEvent.count({ where: { tenantId, balanceEntryId: entry.id } })).toBe(1);
    expect((await db.finBalanceEntry.findUniqueOrThrow({ where: { id: entry.id } })).openAmount.toFixed(2)).toBe('24.50');
    expect((await db.finBalanceEvent.findFirstOrThrow({ where: { balanceEntryId: entry.id } })).detailJson).toMatchObject({ paymentDate: '2026-10-10' });
    const filter = (status: string) => records.listPage(t.recordNo, undefined, false, undefined, 20, 0, { paymentStatus: 'incoming_' + status }, actor);
    expect((await filter('partial')).items[0]?.incomingPaymentStatus).toBe('partial');
    await expect(service.record(t.id, request, actor, randomUUID())).rejects.toThrow('changed');
    await service.record(t.id, { ...input, allocation: { entryId: entry.id, expectedRevision: 1 } }, actor, randomUUID());
    expect((await filter('paid')).total).toBe(1);
    expect((await filter('unknown')).total).toBe(0);
    expect((await db.finBalanceEntry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe('settled');
    await db.procDirectTradeRecord.update({ where: { id: t.id }, data: { saleTotalAmount: '10' } });
    expect((await filter('excess')).total).toBe(1);
    await db.procDirectTradeRecord.update({ where: { id: t.id }, data: { saleCurrencyCode: 'USD' } });
    expect((await filter('recorded')).total).toBe(1);
  });

  it('preserves journal chronology for a backdated and a same-day payment after an intervening settlement', async () => {
    const t = await trade(), entry = await debt();
    const intervening = await ledger.settle(entry.id, { remainingAmount: '43', outcome: 'paid', reason: 'customer_payment_received' }, actor, randomUUID());
    const today = new Date().toISOString().slice(0, 10);
    for (const [index, date] of ['2020-01-01', today].entries()) {
      await service.record(t.id, { ...input, amount: '10', paymentDate: date, allocation: { entryId: entry.id, expectedRevision: index + 1 } }, actor, randomUUID());
    }
    const journal = await db.finBalanceEvent.findMany({ where: { tenantId, balanceEntryId: entry.id }, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] });
    expect(journal[0].id).toBe(intervening.eventId);
    expect(journal.map(event => event.openAmountAfter.toFixed(2))).toEqual(['43.00', '33.00', '23.00']);
    expect(journal[1].detailJson).toMatchObject({ paymentDate: '2020-01-01' });
    expect(journal[2].detailJson).toMatchObject({ paymentDate: today });
  });

  it('records historical evidence and links an existing paid event once across trades without posting again', async () => {
    const t = await trade('historical_completed'), competitor = await trade(), entry = await debt();
    await expect(service.record(t.id, { ...input, allocation: { entryId: entry.id, expectedRevision: 0 } }, actor, randomUUID())).rejects.toThrow('historical');
    const old = await ledger.settle(entry.id, { remainingAmount: '24.50', outcome: 'paid', reason: 'customer_payment_received' }, actor, randomUUID());
    const target = { entryId: entry.id, eventId: old.eventId };
    const first = await service.record(t.id, input, actor, randomUUID()), second = await service.record(competitor.id, input, actor, randomUUID());
    expect((await service.workspace(t.id, actor)).incoming.find(item => item.id === entry.id)?.events.map(e => e.id)).toContain(old.eventId);
    const results = await Promise.allSettled([service.allocate(t.id, first.id, target, actor), service.allocate(competitor.id, second.id, target, actor)]);
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    const won = results[0].status === 'fulfilled' ? [t.id, first.id] : [competitor.id, second.id];
    await expect(service.allocate(won[0], won[1], target, actor)).resolves.toEqual({ id: won[1] });
    expect(await db.finBalanceEvent.count({ where: { balanceEntryId: entry.id } })).toBe(1);
  });

  it('enforces direction, currency, party, amount and attachment provenance; hides outgoing totals and filters from unauthorized actors', async () => {
    const t = await trade(), ap = await debt('payable', 'USD', supplier), other = await debt('payable', 'USD', randomUUID());
    const outgoing: TradePaymentRequest = { ...input, direction: 'outgoing', currencyCode: 'USD', amount: '35' };
    const post = (body: TradePaymentRequest) => service.record(t.id, body, actor, randomUUID());
    await expect(post({ ...outgoing, allocation: { entryId: other.id, expectedRevision: 0 } })).rejects.toThrow('same-party');
    await expect(post({ ...input, allocation: { entryId: ap.id, expectedRevision: 0 } })).rejects.toThrow('same-party');
    await expect(post({ ...outgoing, currencyCode: 'GBP', allocation: { entryId: ap.id, expectedRevision: 0 } })).rejects.toThrow('same-party');
    await expect(post({ ...outgoing, amount: '50', allocation: { entryId: ap.id, expectedRevision: 0 } })).rejects.toThrow('exceeds');
    const attachment = await db.attachment.create({ data: { tenantId, entityType: 'direct_trade_record', entityId: t.id, fileName: 'proof.pdf',
      fileSize: 12, uploadedBy: actor.login, uploadedByUserId: actor.id, storageKey: 'proof-test' } });
    await expect(post({ ...outgoing, attachmentId: randomUUID() })).rejects.toThrow('attachment');
    await post({ ...outgoing, attachmentId: attachment.id, allocation: { entryId: ap.id, expectedRevision: 0 } });
    const data = await service.workspace(t.id, actor);
    expect(data.payments[0]).toMatchObject({ direction: 'outgoing', attachmentId: attachment.id, balanceEvent: { balanceEntry: { id: ap.id } } });
    const limited = { ...actor, permissions: actor.permissions.filter(p => p !== 'pricing.cost.read') };
    expect((await service.workspace(t.id, limited)).payments).toEqual([]);
    await expect(service.record(t.id, outgoing, limited, randomUUID())).rejects.toThrow('cost');
    await expect(records.listPage(t.recordNo, undefined, true, undefined, 10, 0, { paymentStatus: 'outgoing_paid' }, limited)).rejects.toThrow('access');
    await expect(service.workspace(t.id, { ...actor, tenantId: randomUUID() })).rejects.toThrow('access');
    await expect(service.workspace(t.id, { ...actor, principalType: 'service' })).rejects.toThrow('access');
  });
});
