/**
 * Low-margin alert on the real QuotationsService.recalculatePricing path.
 * Database-free: real PricingService (threshold from a stubbed system setting),
 * real QuotationsService, mocked alerts transport.
 */
import { QuotationsService } from './quotations.service';
import { PricingService } from '../pricing/pricing.service';
import type { AuthUser } from '../auth/auth.types';

const tenantContext = { getTenantId: () => 'tenant-a' };
const prisma = { connectionEnabled: false, connectIfConfigured: jest.fn().mockResolvedValue(false) };
const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const actor = {
  id: 'user-1', login: 'admin', displayName: 'Admin', roles: ['admin'],
  permissions: ['quotation.manage'], tenantId: 'tenant-a',
} as unknown as AuthUser;

async function setup(minMarginPct: string) {
  const alerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
  const settings = { get: jest.fn().mockReturnValue(minMarginPct) };
  const pricing = new PricingService(prisma as never, audit as never, settings as never, tenantContext as never);
  const service = new QuotationsService(
    { getRfqWorkspace: jest.fn(), registerQuotation: jest.fn().mockResolvedValue(undefined) } as never,
    prisma as never,
    { getQuotationWorkspace: jest.fn() } as never,
    audit as never,
    pricing,
    alerts as never,
    tenantContext as never,
    { createHandoff: jest.fn().mockResolvedValue(null) } as never,
    { getRateForDate: jest.fn().mockResolvedValue('3.680000') } as never,
    {} as never,
  );
  const ws = await service.createQuotation(
    {
      requesterCompanyName: 'Acme Corp',
      responsibleUser: 'admin',
      lines: [{ requestedText: 'Widget A', quantity: 10, uom: 'pcs', unitPrice: 50 }],
    } as never,
    actor,
  );
  // Pin cost and price on the stored line: margin = (price - cost) / price
  const bucket: any[] = await (service as any).getQuotations();
  const q = bucket.find((e) => e.quotation.id === ws.quotation.id);
  const line = q.revisions[q.revisions.length - 1].lines[0];
  const setLine = (cost: string, price: string) => {
    line.costPrice = cost;
    line.overridePrice = price;
  };
  alerts.createAlert.mockClear();
  return { service, alerts, settings, id: ws.quotation.id as string, setLine, quotationNo: q.quotation.quotationNo as string };
}

describe('QuotationsService.recalculatePricing low-margin alert', () => {
  it('raises one low_margin_warning for the quotation when a line is below the minimum', async () => {
    const { service, alerts, id, setLine, quotationNo } = await setup('10');
    setLine('95', '100'); // 5% < 10%
    await service.recalculatePricing(id, actor);
    expect(alerts.createAlert).toHaveBeenCalledTimes(1);
    expect(alerts.createAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'low_margin_warning',
        entityType: 'quotation',
        entityId: id,
        entityLabel: quotationNo,
      }),
    );
  });

  it('raises no alert when the margin is exactly at the minimum (strict <)', async () => {
    const { service, alerts, id, setLine } = await setup('10');
    setLine('90', '100'); // exactly 10%
    await service.recalculatePricing(id, actor);
    expect(alerts.createAlert).not.toHaveBeenCalled();
  });

  it('raises no alert when the margin is above the minimum', async () => {
    const { service, alerts, id, setLine } = await setup('10');
    setLine('70', '100');
    await service.recalculatePricing(id, actor);
    expect(alerts.createAlert).not.toHaveBeenCalled();
  });

  it('uses the configured min_margin_pct to decide', async () => {
    const { service, alerts, id, setLine } = await setup('25');
    setLine('80', '100'); // 20% passes the default 10% but not 25%
    await service.recalculatePricing(id, actor);
    expect(alerts.createAlert).toHaveBeenCalledTimes(1);
  });

  it('shows the threshold used for this calculation even if the setting changes', async () => {
    const { service, alerts, settings, id, setLine } = await setup('25');
    settings.get.mockReturnValueOnce('25').mockReturnValue('10');
    setLine('80', '100');
    await service.recalculatePricing(id, actor);
    const { detail } = alerts.createAlert.mock.calls[0][0];
    expect(detail).toContain('25%');
    expect(detail).not.toContain('10%');
  });
});
