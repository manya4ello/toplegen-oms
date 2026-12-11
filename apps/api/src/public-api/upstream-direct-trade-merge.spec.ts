import type { AuthUser } from '../auth/auth.types';
import { SERVICE_CUSTOMER_COMMISSION_KEY, SERVICE_PRINCIPAL_ALLOWED_KEY } from '../auth/service-principal.decorator';
import { withDirectTradeCostVisibility } from '../procurement/direct-trade-cost-visibility';
import { ProcurementController } from '../procurement/procurement.controller';
import { OperationalApiController } from './operational-api.controller';

const actor: AuthUser = {
  id: 'synthetic-agent', tenantId: 'synthetic-tenant', login: 'synthetic-agent',
  displayName: 'Synthetic agent', roles: [], principalType: 'service',
  permissions: ['purchase_order.read', 'pricing.cost.read'],
};

describe('upstream cost visibility combined with accepted direct-trade reads', () => {
  it('retains the customer projection even when the service has cost rights and keeps pagination/search', async () => {
    const source = { id: 'trade', recordNo: 'TRD-1', saleReference: 'INV-1', saleTotalAmount: '100',
      trackingStage: 'shipped', expectedArrivalDate: '2026-12-01',
      incomingPaymentStatus: 'PRIVATE_INCOMING', outgoingPaymentStatus: 'PRIVATE_OUTGOING', supplierCompanyName: 'PRIVATE_VENDOR', purchaseTotalAmount: 'PRIVATE_AMOUNT', notes: 'PRIVATE_NOTE' };
    const trades = { listPage: jest.fn().mockResolvedValue({ items: [source], total: 26, limit: 25, offset: 0, hasMore: true, nextOffset: 25 }) };
    const controller: OperationalApiController = Object.assign(Object.create(OperationalApiController.prototype), { directTradeRecordService: trades });
    const page = await controller.listDirectTradeRecords('TRD', undefined, 'false', 'record_asc', '25', '0', actor);
    const visible = withDirectTradeCostVisibility(page, actor);
    expect(trades.listPage).toHaveBeenCalledWith('TRD', undefined, false, 'record_asc', 25, 0, { customerFacingSearch: true }, actor);
    expect(visible).toMatchObject({ total: 26, hasMore: true, nextOffset: 25,
      items: [{ trackingStage: 'shipped', expectedArrivalDate: '2026-12-01', customerPayment: { status: 'unknown', reason: 'direct_trade_payment_not_disclosed' } }] });
    expect(JSON.stringify(visible)).not.toContain('PRIVATE_');
  });

  it('does not open service mutations when upstream interceptors are added', () => {
    for (const name of ['listDirectTradeRecords', 'getDirectTradeRecord'] as const) {
      expect(Reflect.getMetadata(SERVICE_PRINCIPAL_ALLOWED_KEY, OperationalApiController.prototype[name])).toBe(true);
    }
    for (const name of ['createDirectTradeRecord', 'voidDirectTradeRecord', 'restoreDirectTradeRecord'] as const) {
      expect(Reflect.getMetadata(SERVICE_PRINCIPAL_ALLOWED_KEY, OperationalApiController.prototype[name])).not.toBe(true);
    }
    for (const name of ['listSalesOrders', 'getSalesOrder'] as const) {
      expect(Reflect.getMetadata(SERVICE_CUSTOMER_COMMISSION_KEY, OperationalApiController.prototype[name])).toBe(true);
    }
  });

  it('retains native stage and arrival filters beside the upstream cost interceptor', async () => {
    const trades = { listPage: jest.fn().mockResolvedValue({ items: [] }) };
    const controller: ProcurementController = Object.assign(Object.create(ProcurementController.prototype), { directTradeRecordService: trades });
    await controller.listDirectTradeRecords(undefined, undefined, undefined, undefined, '25', '0', 'shipped', 'overdue');
    expect(trades.listPage).toHaveBeenCalledWith(undefined, undefined, false, undefined, 25, 0, { stage: 'shipped', arrival: 'overdue' }, undefined);
  });
});
