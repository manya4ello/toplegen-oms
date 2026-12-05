import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { registeredRoutes } from '../../test/helpers/registered-routes';
import type { AuthUser } from '../auth/auth.types';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { ProcurementController } from './procurement.controller';
import {
  DirectTradeCostVisibilityInterceptor,
  withDirectTradeCostVisibility,
} from './direct-trade-cost-visibility';

// Risk: what the company paid on a direct trade reaches someone without the
// right to see cost (owner decision 2026-11-04).

const actor = (permissions: string[]) => ({ id: 'u', permissions }) as unknown as AuthUser;
const record = () => ({
  id: 'dt-1',
  purchaseGoodsAmount: '900.00',
  purchaseAdditionalCost: '100.00',
  purchaseTotalAmount: '1000.00',
  saleTotalAmount: '1500.00',
  supplierCompanyName: 'Supplier Ltd',
  lines: [{ description: 'Mill', purchaseUnitPrice: 9, saleUnitPrice: 15 }],
});

describe('direct trade purchase amounts', () => {
  it('are hidden, at any depth, from someone without cost rights; the sale side stays', () => {
    const page = { items: [record()], total: 1 };

    const seen = withDirectTradeCostVisibility(page, actor(['purchase_order.read']));

    expect(seen.items[0]).toMatchObject({
      purchaseGoodsAmount: null,
      purchaseAdditionalCost: null,
      purchaseTotalAmount: null,
      saleTotalAmount: '1500.00',
      supplierCompanyName: 'Supplier Ltd',
      lines: [{ purchaseUnitPrice: null, saleUnitPrice: 15 }],
    });
    expect(page.items[0].purchaseTotalAmount).toBe('1000.00');
  });

  it('are shown to someone with cost rights', () => {
    const seen = withDirectTradeCostVisibility(record(), actor(['purchase_order.read', 'pricing.cost.read']));

    expect(seen).toEqual(record());
  });

  // Real registered routes (AppModule graph + Nest decorator metadata), not a text scan of
  // one controller's prefix: a route counts as direct-trade when its full path or its handler
  // name says so, whichever controller or constant it came from.
  const directTradeRoutes = () =>
    registeredRoutes().filter(
      (route) => /direct-?trade/i.test(route.path) || /direct-?trade/i.test(route.handlerName),
    );

  it.each([
    ['internal', ProcurementController],
    ['external', OperationalApiController],
  ] as const)('are guarded on every %s direct-trade route', (_name, controller) => {
    const routes = directTradeRoutes().filter((route) => route.controller === controller);

    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect([route.file, route.handlerName, route.path, Reflect.getMetadata(INTERCEPTORS_METADATA, route.handler)])
        .toEqual([route.file, route.handlerName, route.path, expect.arrayContaining([DirectTradeCostVisibilityInterceptor])]);
    }
  });

  it('are guarded on direct-trade routes of every other controller too', () => {
    const others = directTradeRoutes().filter(
      (route) => route.controller !== ProcurementController && route.controller !== OperationalApiController,
    );

    for (const route of others) {
      expect([route.file, route.handlerName, route.path, Reflect.getMetadata(INTERCEPTORS_METADATA, route.handler)])
        .toEqual([route.file, route.handlerName, route.path, expect.arrayContaining([DirectTradeCostVisibilityInterceptor])]);
    }
  });

  // A correction form filled from hidden amounts would save them back as empty.
  it.each(['correctDirectTradeFinancialFacts', 'getDirectTradeFinancialCorrection'] as const)(
    'can be corrected only with cost rights (%s)',
    (method) => {
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, ProcurementController.prototype[method])).toEqual(
        expect.arrayContaining(['purchase_order.write', 'pricing.cost.read']),
      );
    },
  );
});
