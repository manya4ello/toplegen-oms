import { Prisma } from '@prisma/client';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';

const p = { activeTenantId: 'tenant-a', companyId: 'company-a' } as PortalPrincipal;
const receiverId = '11111111-1111-4111-8111-111111111111';
const snapshot = { schemaVersion: 1, scheme: 'direct_customer', shipTo: { companyId: receiverId, name: 'Saved recipient' } };
function setup() {
  const order = { id: 'order-a', orderNo: 'SO-A', tenantId: p.activeTenantId, companyId: p.companyId, participantsJson: snapshot as unknown };
  const shipment = { id: 'shipment', sourceSalesOrderId: order.id as string | null, linkedSalesOrderNo: order.orderNo, updatedAt: new Date(), lines: [], events: [], toLocation: 'NOT A RECIPIENT' };
  const company = { id: p.companyId, tenantId: p.activeTenantId, creditLimit: new Prisma.Decimal('123456789012345678.123456'), creditLimitCurrency: 'EUR' as string | null };
  const db = { connectionEnabled: true, salesOrder: { findMany: jest.fn().mockResolvedValue([order]) }, logShipment: { findFirst: jest.fn().mockResolvedValue(shipment) }, crmCompany: { findFirst: jest.fn().mockResolvedValue(company) }, finBalanceEntry: { findMany: jest.fn().mockResolvedValue([]) } };
  const service = new PortalService(db as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  return { db, service, order, shipment, company };
}

describe('FEAT105 saved recipient and configured credit', () => {
  it('returns only saved recipient name from exact authorized order', async () => {
    const { service } = setup();
    const result = await service.getMyShipment('shipment', p);
    expect(result).toMatchObject({ receiverName: 'Saved recipient', linkedOrderId: 'order-a', canConfirmDelivery: false });
    expect(JSON.stringify(result)).not.toContain(receiverId);
  });

  it.each([null, {}, { ...snapshot, schemaVersion: 2 }, { ...snapshot, scheme: 'unknown' }, { ...snapshot, shipTo: { name: 'No identity' } }, { ...snapshot, shipTo: { companyId: receiverId, name: '   ' } }])('does not guess a recipient from invalid snapshot %p', async (value) => {
    const { order, service } = setup(); order.participantsJson = value;
    expect(await service.getMyShipment('shipment', p)).toMatchObject({ receiverName: null });
  });

  it('uses unique legacy order number only when source ID absent', async () => {
    const { service, shipment } = setup(); shipment.sourceSalesOrderId = null;
    expect(await service.getMyShipment('shipment', p)).toMatchObject({ receiverName: 'Saved recipient', linkedOrderId: 'order-a' });
  });

  it.each(['foreign-company', 'foreign-tenant', 'missing-id', 'ambiguous-number'])('does not expose recipient for %s', async variant => {
    const { service, db, order, shipment } = setup();
    if (variant === 'foreign-company') order.companyId = 'other';
    if (variant === 'foreign-tenant') order.tenantId = 'other';
    if (variant === 'missing-id') shipment.sourceSalesOrderId = 'other-id';
    if (variant === 'ambiguous-number') { shipment.sourceSalesOrderId = null; db.salesOrder.findMany.mockResolvedValue([order, { ...order, id: 'duplicate' }]); }
    expect(await service.getMyShipment('shipment', p)).toMatchObject({ receiverName: null, linkedOrderId: null });
  });

  it('prefers source ID over conflicting order number', async () => {
    const { service, db, order, shipment } = setup();
    shipment.linkedSalesOrderNo = 'SO-OTHER';
    db.salesOrder.findMany.mockResolvedValue([{ ...order, id: 'other', orderNo: 'SO-OTHER', participantsJson: { ...snapshot, shipTo: { companyId: receiverId, name: 'Wrong recipient' } } }, order]);
    expect(await service.getMyShipment('shipment', p)).toMatchObject({ receiverName: 'Saved recipient', linkedOrderId: 'order-a' });
  });

  it('preserves decimal precision and limit despite missing ledger', async () => {
    const { service, db } = setup();
    expect(await service.getMyBalance(p)).toMatchObject({ state: 'unavailable', reason: 'no_receivable_entries', creditLimit: { amount: '123456789012345678.123456', currencyCode: 'EUR' }, summary: { totalDebt: null } });
    expect(db.crmCompany.findFirst).toHaveBeenCalledWith({ where: { id: p.companyId, tenantId: p.activeTenantId }, select: { id: true, tenantId: true, creditLimit: true, creditLimitCurrency: true } });
  });

  it('distinguishes configured zero from missing limit', async () => {
    const { service, company } = setup(); company.creditLimit = new Prisma.Decimal(0);
    expect(await service.getMyBalance(p)).toMatchObject({ creditLimit: { amount: '0', currencyCode: 'EUR' } });
  });

  it.each(['null', 'negative', 'infinite', 'nan', 'missing-currency', 'invalid-currency', 'foreign-company', 'foreign-tenant'])('does not invent credit for %s', async variant => {
    const { service, db, company } = setup();
    if (variant === 'null') db.crmCompany.findFirst.mockResolvedValue({ ...company, creditLimit: null });
    if (variant === 'negative') company.creditLimit = new Prisma.Decimal(-1);
    if (variant === 'infinite') company.creditLimit = new Prisma.Decimal(Infinity);
    if (variant === 'nan') company.creditLimit = new Prisma.Decimal(NaN);
    if (variant === 'missing-currency') company.creditLimitCurrency = null;
    if (variant === 'invalid-currency') company.creditLimitCurrency = 'EUR USD';
    if (variant === 'foreign-company') company.id = 'other';
    if (variant === 'foreign-tenant') company.tenantId = 'other';
    expect(await service.getMyBalance(p)).toMatchObject({ creditLimit: null });
  });

  it('does not query outside available database and company scope', async () => {
    const { service, db } = setup(); db.connectionEnabled = false;
    expect(await service.getMyBalance(p)).toMatchObject({ creditLimit: null, state: 'unavailable' });
    db.connectionEnabled = true;
    expect(await service.getMyBalance({ ...p, companyId: undefined } as PortalPrincipal)).toMatchObject({ creditLimit: null, state: 'unavailable' });
    expect(db.crmCompany.findFirst).not.toHaveBeenCalled();
  });

  it('does not hide a database error as zero credit', async () => {
    const { service, db } = setup(); db.crmCompany.findFirst.mockRejectedValue(new Error('DB failed'));
    await expect(service.getMyBalance(p)).rejects.toThrow('DB failed');
  });
});
