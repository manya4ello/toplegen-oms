import { DirectTradeDraftService } from './direct-trade-draft.service';
import { DirectTradeSourceMailService } from './direct-trade-source-mail';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { Prisma } from '@prisma/client';
import { registeredRoutes } from '../../test/helpers/registered-routes';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { ContractsService } from '../contracts/contracts.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { DirectTradeContractController } from './direct-trade-contract.controller';
import { DirectTradeRecordService } from './direct-trade-record.service';

const database = process.env.TEST_POSTGRES_URL;
const describePg = database ? describe : describe.skip;
describePg('framework contract and direct trade evidence', () => {
  const tenantId = randomUUID(), companyId = randomUUID(), otherId = randomUUID();
  const actor: AuthUser = { id: randomUUID(), tenantId, displayName: 'Example buyer', login: 'buyer@example.test',
    roles: [], permissions: ['purchase_order.read', 'purchase_order.write', 'companies.read', 'companies.write', 'shipment.read'] };
  const context = { getTenantId: () => tenantId } as never;
  const env = { url: process.env.DATABASE_URL, connect: process.env.DATABASE_AUTO_CONNECT };
  let db: PrismaService, links: DirectTradeContractController, service: DirectTradeRecordService, contracts: ContractsService;
  let orderId: string;
  let drafts: DirectTradeDraftService;
  let audit: AuditService;
  beforeAll(async () => {
    process.env.DATABASE_URL = database;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context);
    await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, slug: tenantId, name: 'Framework test', defaultCurrency: 'EUR', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await db.authUser.create({ data: { tenantId, id: actor.id, login: tenantId + '@example.test', email: tenantId + '@example.test',
      displayName: actor.displayName, rolesJson: [], permissionsJson: actor.permissions } });
    for (const id of [companyId, otherId]) await db.crmCompany.create({ data: { id, tenantId, legalName: id, displayName: id } });
    const order = await db.salesOrder.create({ data: { tenantId, orderNo: 'SO-FRAME', status: 'confirmed', companyId,
      customerCompanyName: companyId, responsibleUserName: '', currencyCode: 'EUR', totalAmount: '10', promisedDate: '', linkedQuotationNo: '', linkedRfqNo: '',
      paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '', linesJson: [], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    orderId = order.id;
    audit = new AuditService(db, context, { get: () => null } as never);
    service = new DirectTradeRecordService(db, context, audit, new IdempotencyService(db));
    drafts = new DirectTradeDraftService(db, context, service, new DirectTradeSourceMailService(db,
      new EmailConnectorAccessService(db)), audit, new IdempotencyService(db));
    contracts = new ContractsService(db, context, audit);
    links = new DirectTradeContractController(db, audit);
  });
  afterAll(async () => {
    if (db?.connectionEnabled) {
      await db.apiIdempotencyKey.deleteMany({ where: { tenantId } });
      await db.procDirectTradeDraft.deleteMany({ where: { tenantId } });
      await db.procDirectTradeRecord.deleteMany({ where: { tenantId } });
      await db.logShipment.deleteMany({ where: { tenantId } });
      await db.procPurchaseOrder.deleteMany({ where: { tenantId } });
      await db.salesOrder.deleteMany({ where: { tenantId } });
      await db.crmContract.deleteMany({ where: { tenantId } });
      await db.crmCompany.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } });
      await db.authUser.deleteMany({ where: { tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
      await db.$disconnect();
    }
    if (env.url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = env.url;
    if (env.connect === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = env.connect;
  });
  const body = () => ({ mode: 'historical_completed' as const, supplierCompanyId: otherId, customerCompanyId: companyId, purchaseCurrencyCode: 'EUR',
    lines: [{ description: 'Test component', quantity: 1, uom: 'ea' }], purchaseReference: randomUUID(), trackingRef: 'TRACK-1' });
  const shipment = (number: string, sourceSalesOrderId?: string) => db.logShipment.create({ data: { tenantId, shipmentNo: number, direction: 'outgoing',
    sourceSalesOrderId, status: 'closed', routeLabel: '', logisticsOwner: '', trackingRef: '', mode: '', carrierName: '', fromLocation: '', toLocation: '',
    customsState: '', completionSummary: '', nextAction: '', milestonesJson: [], loadsJson: [], receiptsJson: [], summaryJson: {}, timelineJson: [] } });
  const contract = () => contracts.create({ companyId, number: randomUUID(), kind: 'sales', status: 'active' }, actor);

  it('registers the staff and PAT routes on the application module graph', () => {
    const paths = registeredRoutes().filter(route => route.controller === DirectTradeContractController).map(route => route.path);
    for (const prefix of ['/trade-contracts', '/api/v1/trade-contracts']) {
      for (const path of ['eligible', ':id/eligible-shipments', ':id/trades', ':id/shipments', 'trades/:id/link']) {
        expect(paths).toContain(prefix + '/' + path);
      }
    }
  });

  it('links a new and a legacy trade, supports split/consolidated shipments, paginates distinct backlinks, preserves evidence after closure', async () => {
    const ctr = await contract(), first = await shipment('SH-1', orderId), second = await shipment('SH-2', orderId);
    const input = { ...body(), contractId: ctr.id, shipmentIds: [first.id, second.id, first.id] };
    const key = randomUUID();
    const a = await service.create(input, actor, key);
    expect(a.contract).toMatchObject({ id: ctr.id });
    expect(a.contractShipments?.map(s => s.id)).toEqual([first.id, second.id]);
    expect((await service.create(input, actor, key)).id).toBe(a.id);
    const b = await service.create({ ...body(), mode: 'direct_active' }, actor, randomUUID());
    const link = { contractId: ctr.id, shipmentIds: [second.id], expectedUpdatedAt: b.updatedAt };
    await Promise.all([links.link(actor, b.id, link), links.link(actor, b.id, link)]);
    expect(await db.authAuditEvent.count({ where: { tenantId, entityId: b.id, action: 'procurement.direct_trade_contract_linked' } })).toBe(1);
    expect(await links.trades(actor, ctr.id, '1', '0')).toMatchObject({ items: [{ id: a.id }], nextOffset: 1 });
    expect(await links.trades(actor, ctr.id, '1', '1')).toMatchObject({ items: [{ id: b.id }], nextOffset: null });
    expect((await links.shipments(actor, ctr.id)).items.map(s => s.id)).toEqual([first.id, second.id]);
    await expect(contracts.update(ctr.id, { number: ctr.number, kind: 'purchase' }, actor)).rejects.toMatchObject({ status: 409 });
    await contracts.changeStatus(ctr.id, { status: 'closed' }, actor);
    expect((await links.shipments(actor, ctr.id)).items).toHaveLength(2);
    expect((await service.get(b.id, actor)).contract).toMatchObject({ status: 'closed' });
    const newer = await service.create(body(), actor, randomUUID());
    await expect(links.link(actor, newer.id, { ...link, expectedUpdatedAt: newer.updatedAt })).rejects.toMatchObject({ status: 409 });
    await contracts.void(ctr.id, { reason: 'Correction of framework' }, actor);
    expect((await links.trades(actor, ctr.id)).items).toHaveLength(2);
  });

  it('keeps authorized contract evidence on a draft and creates its operational links only on confirmation', async () => {
    const ctr = await contract(), delivery = await shipment('SH-DRAFT', orderId);
    const restricted = { ...actor, permissions: actor.permissions.filter(p => p !== 'companies.read') };
    const noShipments = { ...actor, permissions: actor.permissions.filter(p => p !== 'shipment.read') };
    const input = { ...body(), purchaseCurrencyCode: undefined, supplierCompanyId: undefined,
      contractId: ctr.id, shipmentIds: [delivery.id] };
    await expect(drafts.create(input, restricted, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(drafts.create(input, noShipments, randomUUID())).rejects.toMatchObject({ status: 403 });
    const draft = await drafts.create(input, actor, randomUUID());
    expect(await drafts.get(draft.id, actor)).toMatchObject({ contractId: ctr.id, shipmentIds: [delivery.id], lines: input.lines });
    expect(await drafts.get(draft.id, restricted)).not.toHaveProperty('contractId');
    expect(await drafts.get(draft.id, noShipments)).not.toHaveProperty('shipmentIds');
    expect((await links.trades(actor, ctr.id)).items).toHaveLength(0);
    expect((await links.shipments(actor, ctr.id)).items).toHaveLength(0);
    const ready = await drafts.update(draft.id, { expectedUpdatedAt: draft.updatedAt,
      supplierCompanyId: otherId, purchaseCurrencyCode: 'EUR' }, actor, randomUUID());
    await expect(drafts.confirm(draft.id, ready.updatedAt, restricted, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(drafts.confirm(draft.id, ready.updatedAt, noShipments, randomUUID())).rejects.toMatchObject({ status: 403 });
    expect(await db.procDirectTradeRecord.count({ where: { tenantId, id: draft.id } })).toBe(0);
    expect(await db.directTradeShipmentLink.count({ where: { tenantId, tradeId: draft.id } })).toBe(0);
    expect(await db.procDirectTradePayment.count({ where: { tenantId, recordId: draft.id } })).toBe(0);
    expect(await drafts.get(draft.id, actor)).toEqual(ready);
    const confirmed = await drafts.confirm(draft.id, ready.updatedAt, actor, randomUUID());
    expect(confirmed).toMatchObject({ id: draft.id, contract: { id: ctr.id }, contractShipments: [{ id: delivery.id }], lines: input.lines });
    expect((await links.trades(actor, ctr.id)).items.map(row => row.id)).toEqual([draft.id]);
    expect(await db.directTradeShipmentLink.count({ where: { tenantId, tradeId: draft.id } })).toBe(1);
  });

  it('removes an expired draft link with a fresh revision and confirms the same record without losing evidence', async () => {
    const original = await contract(), replacement = await contract(), delivery = await shipment('SH-DRAFT-CLOSED', orderId);
    const input = { ...body(), notes: 'Recorded evidence', contractId: original.id, shipmentIds: [delivery.id] };
    const draft = await drafts.create(input, actor, randomUUID());
    const selected = await drafts.update(draft.id, { expectedUpdatedAt: draft.updatedAt, contractId: replacement.id,
      shipmentIds: [delivery.id] }, actor, randomUUID());
    await contracts.changeStatus(replacement.id, { status: 'closed' }, actor);
    await expect(drafts.confirm(draft.id, selected.updatedAt, actor, randomUUID())).rejects.toMatchObject({ status: 409 });
    expect(await drafts.get(draft.id, actor)).toMatchObject({ updatedAt: selected.updatedAt, notes: input.notes,
      contract: { id: replacement.id, status: 'closed' }, shipmentIds: [delivery.id] });
    expect(await db.procDirectTradeRecord.count({ where: { tenantId, id: draft.id } })).toBe(0);
    const clear = { expectedUpdatedAt: selected.updatedAt, contractId: null, shipmentIds: [] };
    for (const remove of ['companies.read', 'shipment.read']) {
      const limited = { ...actor, permissions: actor.permissions.filter(p => p !== remove) };
      await expect(drafts.update(draft.id, clear, limited, randomUUID())).rejects.toMatchObject({ status: 403 });
    }
    await expect(drafts.update(draft.id, { ...clear, expectedUpdatedAt: draft.updatedAt }, actor, randomUUID()))
      .rejects.toMatchObject({ response: { code: 'DIRECT_TRADE_DRAFT_CHANGED' } });
    const detached = await drafts.update(draft.id, clear, actor, randomUUID());
    expect(detached).not.toHaveProperty('contractId');
    expect(detached).not.toHaveProperty('shipmentIds');
    const confirmed = await drafts.confirm(draft.id, detached.updatedAt, actor, randomUUID());
    expect(confirmed).toMatchObject({ id: draft.id, customerCompanyId: companyId, notes: input.notes, lines: input.lines });
    expect(confirmed).not.toHaveProperty('contract');
    expect(await db.directTradeShipmentLink.count({ where: { tenantId, tradeId: draft.id } })).toBe(0);
  });

  it('accepts verified older order snapshots and numbers, rejects conflicting evidence and opposite-side shipments', async () => {
    const ctr = await contract();
    const older = await shipment('SH-LEGACY'), conflict = await shipment('SH-CONFLICT'), inbound = await shipment('SH-INBOUND', orderId);
    await db.logShipment.update({ where: { id: older.id }, data: { direction: 'legacy', linkedSalesOrderNo: 'SO-FRAME' } });
    await db.logShipment.update({ where: { id: conflict.id }, data: { direction: 'legacy', linkedSalesOrderNo: 'SO-FRAME', linkedSalesOrderJson: { id: randomUUID() } } });
    await db.logShipment.update({ where: { id: inbound.id }, data: { direction: 'incoming' } });
    const options = (await links.shipmentOptions(actor, ctr.id)).items.map(row => row.id);
    expect(options).toContain(older.id);
    expect(options).not.toContain(conflict.id);
    expect(options).not.toContain(inbound.id);
    const created = await service.create({ ...body(), contractId: ctr.id, shipmentIds: [older.id] }, actor, randomUUID());
    expect(created.contractShipments).toMatchObject([{ id: older.id }]);
  });

  it('links incoming shipments on a purchase contract and rolls back the entire later link when audit writing fails', async () => {
    const ctr = await contracts.create({ companyId: otherId, number: randomUUID(), kind: 'purchase' }, actor);
    const po = await db.procPurchaseOrder.create({ data: { tenantId, poNo: 'PO-FRAME', origin: 'external_document', status: 'confirmed', supplierCompanyId: otherId,
      supplierCompanyName: otherId, responsibleUser: '', linkedOrderNo: '', totalAmount: '10', etaDate: '', paymentTerms: '', incoterm: '',
      nextAction: '', linesJson: [], linkedSalesOrderJson: Prisma.JsonNull, sourceOfferJson: Prisma.JsonNull, linkedShipmentsJson: [], timelineJson: [] } });
    const delivery = await shipment('SH-PURCHASE');
    await db.logShipment.update({ where: { id: delivery.id }, data: { direction: 'incoming', sourcePurchaseOrderId: po.id } });
    expect((await links.shipmentOptions(actor, ctr.id)).items.map(row => row.id)).toContain(delivery.id);
    const row = await service.create(body(), actor, randomUUID());
    const command = { contractId: ctr.id, shipmentIds: [delivery.id], expectedUpdatedAt: row.updatedAt };
    const failure = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('simulated audit failure'));
    try {
      await expect(links.link(actor, row.id, command)).rejects.toThrow('simulated audit failure');
    } finally { failure.mockRestore(); }
    expect((await service.get(row.id, actor)).updatedAt).toBe(row.updatedAt);
    expect((await links.trades(actor, ctr.id)).items).toEqual([]);
    expect((await links.shipments(actor, ctr.id)).items).toEqual([]);
    await links.link(actor, row.id, command);
    expect((await links.shipments(actor, ctr.id)).items).toMatchObject([{ id: delivery.id }]);
  });

  it('validates tenant, side, visibility, lifecycle, revision and shipment source before any write', async () => {
    const ctr = await contract(), orphan = await shipment('SH-ORPHAN');
    const initial = await db.procDirectTradeRecord.count({ where: { tenantId } });
    await expect(service.create({ ...body(), contractId: ctr.id, shipmentIds: [orphan.id] }, actor, randomUUID())).rejects.toMatchObject({ status: 400 });
    await expect(service.create({ ...body(), contractId: ctr.id, customerCompanyId: otherId }, actor, randomUUID())).rejects.toMatchObject({ status: 409 });
    const restricted = { ...actor, roles: ['sales_manager'] };
    await expect(service.create({ ...body(), contractId: ctr.id }, restricted, randomUUID())).rejects.toMatchObject({ status: 404 });
    await expect(service.create({ ...body(), contractId: ctr.id }, { ...actor, permissions: [] }, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(links.trades({ ...actor, tenantId: randomUUID() }, ctr.id)).rejects.toMatchObject({ status: 404 });
    const expired = await contracts.create({ companyId, number: randomUUID(), kind: 'sales', validUntil: '2001-01-01' }, actor);
    await expect(service.create({ ...body(), contractId: expired.id }, actor, randomUUID())).rejects.toMatchObject({ status: 409 });
    expect((await links.eligible(actor, undefined, companyId)).items.map(c => c.id)).toContain(ctr.id);
    expect((await links.eligible(actor, undefined, companyId)).items.map(c => c.id)).not.toContain(expired.id);
    expect(await db.procDirectTradeRecord.count({ where: { tenantId } })).toBe(initial);
    const record = await service.create(body(), actor, randomUUID());
    await expect(links.link(actor, record.id, { contractId: ctr.id, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' })).rejects.toMatchObject({ status: 409 });
    await links.link(actor, record.id, { contractId: ctr.id, expectedUpdatedAt: record.updatedAt });
    expect((await service.get(record.id, restricted)).contract).toBeUndefined();
    expect((await service.get(record.id, { ...actor, permissions: [] })).contract).toBeUndefined();
  });
});
