import type { ExecutionContext } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { SearchService } from '../search/search.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import { ProcurementController } from './procurement.controller';

const reader: AuthUser = { id: 'synthetic-person', tenantId: 'synthetic-tenant', login: 'synthetic-person',
  displayName: 'Synthetic reader', principalType: 'human', roles: [], permissions: ['purchase_order.read'] };
const costReader: AuthUser = { ...reader, permissions: [...reader.permissions, 'pricing.cost.read'] };
const bot: AuthUser = { ...costReader, principalType: 'service' };
const total = '874126.93';
const goods = '761204.81';
const sale = '352987.64';

function fixture() {
  const row: Record<string, unknown> = { id: 'synthetic-trade', tenantId: reader.tenantId, recordNo: 'TRD-SYNTHETIC',
    mode: 'historical_completed', status: 'recorded', supplierCompanyName: 'Native visible supplier',
    customerCompanyName: 'Visible customer', purchaseReference: 'SOURCE-REF', saleReference: 'SALE-REF',
    purchaseTotalAmount: new Prisma.Decimal(total), purchaseGoodsAmount: new Prisma.Decimal(goods),
    saleTotalAmount: new Prisma.Decimal(sale), linesJson: [], createdAt: new Date(), updatedAt: new Date() };
  // Emulate database equality/contains/status only; authorization comes from
  // the real service's generated predicate, not from the persistence double.
  function matches(where: Prisma.ProcDirectTradeRecordWhereInput) {
    if (typeof where.status === 'string' && row.status !== where.status) return false;
    if (where.status && typeof where.status === 'object' && row.status === where.status.not) return false;
    return !where.OR || where.OR.some(clause => Object.entries(clause).some(([field, condition]) => {
      if (condition instanceof Prisma.Decimal) return String(row[field]) === condition.toString();
      return condition && typeof condition === 'object' && 'contains' in condition &&
        String(row[field] ?? '').toLowerCase().includes(String(condition.contains).toLowerCase());
    }));
  }
  const records = {
    findMany: jest.fn(async ({ where, skip = 0, take = 1 }: { where: Prisma.ProcDirectTradeRecordWhereInput; skip?: number; take?: number }) =>
      matches(where) ? [row].slice(skip, skip + take) : []),
    count: jest.fn(async ({ where }: { where: Prisma.ProcDirectTradeRecordWhereInput }) => matches(where) ? 1 : 0),
  };
  const tx = { procDirectTradeRecord: records };
  const core = new DirectTradeRecordService({ connectionEnabled: true, ...tx,
    $transaction: (operation: (client: typeof tx) => unknown) => operation(tx) } as never,
    { getTenantId: () => reader.tenantId } as never, {} as never, {} as never);
  const native: ProcurementController = Object.assign(Object.create(ProcurementController.prototype), { directTradeRecordService: core });
  const external: OperationalApiController = Object.assign(Object.create(OperationalApiController.prototype), { directTradeRecordService: core });
  return { core, native, external, records };
}

describe('direct-trade cost search follows authenticated visibility', () => {
  it.each([undefined, reader])('cannot identify hidden totals/goods through rows or counts without cost permission (%p)', async actor => {
    const { core } = fixture();
    for (const q of [total, goods]) {
      expect(await core.listPage(q, undefined, false, undefined, 25, 0, undefined, actor)).toMatchObject({ total: 0, voidedTotal: 0, items: [] });
      expect(await core.list(q, undefined, true, undefined, actor)).toEqual([]);
    }
  });

  it('keeps visible sale totals, supplier names and references searchable by a native reader', async () => {
    const { core } = fixture();
    for (const q of [sale, 'Native visible supplier', 'SOURCE-REF', 'SALE-REF']) {
      expect(await core.listPage(q, undefined, false, undefined, 25, 0, undefined, reader)).toMatchObject({ total: 1, items: [{ id: 'synthetic-trade' }] });
    }
  });

  it('keeps full amount search for an authenticated cost reader', async () => {
    const { core } = fixture();
    for (const q of [total, goods]) {
      expect(await core.listPage(q, undefined, false, undefined, 25, 0, undefined, costReader)).toMatchObject({ total: 1 });
      expect(await core.list(q, undefined, true, undefined, costReader)).toHaveLength(1);
    }
  });

  it('ignores caller cost flags and never lets a cost-authorized bot opt out of customer-only search', async () => {
    const { core } = fixture();
    const untrusted = { customerFacingSearch: false, includeCostSearch: true, actor: costReader };
    expect(await core.listPage(total, undefined, false, undefined, 25, 0, untrusted, reader)).toMatchObject({ total: 0, items: [] });
    for (const q of [total, goods, 'Native visible supplier', 'SOURCE-REF']) {
      expect(await core.listPage(q, undefined, false, undefined, 25, 0, untrusted, bot)).toMatchObject({ total: 0, items: [] });
    }
  });

  it.each(['native', 'external'] as const)('binds %s cost scope to request.user despite spoofed client query fields', async name => {
    const f = fixture();
    const controller = name === 'native' ? ProcurementController : OperationalApiController;
    const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, 'listDirectTradeRecords');
    const entries = Object.values(metadata) as Array<{ factory?: (data: unknown, context: ExecutionContext) => AuthUser }>;
    const actorFactory = entries.find(entry => entry.factory)?.factory;
    expect(actorFactory).toBeDefined();
    if (!actorFactory) throw new Error('Authenticated actor binding is missing');
    const authenticated = actorFactory(undefined, { switchToHttp: () => ({ getRequest: () => ({ user: reader,
      query: { actor: costReader, includeCostSearch: 'true', customerFacingSearch: 'false' } }) }) } as unknown as ExecutionContext);
    const page = name === 'native'
      ? await f.native.listDirectTradeRecords(total, undefined, undefined, undefined, '25', '0', undefined, undefined, authenticated)
      : await f.external.listDirectTradeRecords(total, undefined, undefined, undefined, '25', '0', authenticated);
    expect(page).toMatchObject({ total: 0, items: [] });
  });

  it.each([['noncost', reader, 0], ['cost', costReader, 1], ['bot with cost', bot, 0]] as const)(
    'preserves trusted global-search scope for %s without formatting purchase amounts', async (_label, actor, expected) => {
      const { core } = fixture();
      const list = jest.spyOn(core, 'list');
      const search = new SearchService({} as never, { listProducts: async () => [] } as never,
        { listRfqs: async () => [] } as never, { listQuotations: async () => [] } as never,
        { listSalesOrders: async () => [] } as never, { listPurchaseOrders: async () => [] } as never,
        { listShipments: async () => [] } as never, core, { connectionEnabled: false } as never, {} as never);
      const results = await search.search(total, actor);
      expect(list).toHaveBeenCalledWith(total, undefined, true, undefined, actor);
      expect(results.filter(result => result.type === 'trade')).toHaveLength(expected);
      expect(JSON.stringify(results)).not.toContain(total);
      if (actor.principalType === 'service') expect(await search.search('Native visible supplier', actor)).toEqual([]);
    },
  );
});
