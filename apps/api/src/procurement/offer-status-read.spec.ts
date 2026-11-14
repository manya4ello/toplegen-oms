import { ProcurementService } from './procurement.service';
import { ProcurementController } from './procurement.controller';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';

const actor = { id: 'actor-1', tenantId: 'tenant-1', permissions: ['purchase_order.write'] } as AuthUser;
function harness(enabled = true) {
  const findFirst = jest.fn().mockResolvedValue({ id: 'offer-1', status: 'reviewed' });
  const service = new ProcurementService({} as never, { connectionEnabled: enabled, procSupplierOffer: { findFirst } } as never, {} as never, {} as never, { getTenantId: () => 'tenant-1' } as never, {} as never, {} as never);
  return { service, findFirst };
}
it('reads minimal durable status with explicit tenant scope', async () => {
  const { service, findFirst } = harness();
  await expect(service.getOfferStatus('offer-1', actor)).resolves.toEqual({ id: 'offer-1', status: 'reviewed' });
  expect(findFirst).toHaveBeenCalledWith({ where: { id: 'offer-1', tenantId: 'tenant-1' }, select: { id: true, status: true } });
});
it('rejects cross-tenant identity before accessing the database', async () => {
  const { service, findFirst } = harness();
  await expect(service.getOfferStatus('offer-1', { ...actor, tenantId: 'tenant-2' })).rejects.toThrow('Actor tenant');
  expect(findFirst).not.toHaveBeenCalled();
});
it('does not use a cached or memory-only result as durable proof', async () => {
  const { service, findFirst } = harness(false);
  await expect(service.getOfferStatus('offer-1', actor)).rejects.toThrow('Durable offer status is unavailable');
  expect(findFirst).not.toHaveBeenCalled();
});
it('returns missing for a record outside this tenant without exposing its status', async () => {
  const { service, findFirst } = harness(); findFirst.mockResolvedValue(null);
  await expect(service.getOfferStatus('other-offer', actor)).rejects.toThrow('Supplier offer not found');
});
it('lets only a purchase-order writer read the durable offer status that gates a repeat', () => {
  expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, ProcurementController.prototype.getOfferStatus)).toEqual(['purchase_order.write']);
});
