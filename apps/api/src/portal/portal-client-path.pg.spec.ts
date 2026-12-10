import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ApiExceptionFilter } from '../common/api-exception.filter';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import type { TestUtilsService } from '../test-utils/test-utils.service';

type Fixtures = Awaited<ReturnType<TestUtilsService['setupU11ReferencePortal']>>;
type Json = Record<string, never> & Record<string, unknown>;

// Risk Г-6: the whole client portal path, through real HTTP, guards and PostgreSQL. Two customers of
// one tenant (the fixture's "other" records) and a second tenant stand in for everybody else.
// The Next.js layer is not here: e2e/portal-reference.spec.ts drives the same fixture in a browser.
const describePg = process.env.PORTAL_CLIENT_PATH_PG_TESTS === 'true' ? describe : describe.skip;

describePg('client portal path on PostgreSQL', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let utils: TestUtilsService;
  let buyer: Fixtures;
  let otherTenant: Fixtures;
  let session: string;
  let otherTenantSession: string;
  let foreign: { quotationId: string; orderId: string; shipmentId: string; rfqId: string };
  const foreignRfqNo = 'RFQ-OTHER-COMPANY';
  const foreignTrialNo = 'TR-OTHER-COMPANY';

  const http = () => request(app.getHttpServer());
  const get = (path: string, token = session) => http().get(path).set('Authorization', `Bearer ${token}`);
  const post = (path: string, data: object, token = session, key?: string) => {
    const call = http().post(path).set('Authorization', `Bearer ${token}`);
    if (key) call.set('Idempotency-Key', key);
    return call.send(data);
  };
  const signIn = (email: string, password: string) => http().post('/portal/auth/login').send({ email, password });
  const body = async (path: string, token = session) => {
    const response = await get(path, token);
    expect({ path, status: response.status }).toEqual({ path, status: 200 });
    return response.body as Json;
  };
  const proofOf = async (quotationId: string, token: string) => {
    const shown = await body(`/portal/quotations/${quotationId}`, token);
    return { revisionId: shown.revisionId, revisionNo: shown.revisionNo, revisionSnapshotHash: shown.revisionSnapshotHash };
  };
  const quotationState = async (id: string) => {
    const row = await db.salesQuotation.findUniqueOrThrow({ where: { id }, select: { status: true, timelineJson: true } });
    return { status: row.status, events: (row.timelineJson as unknown[]).length };
  };
  const ordersFromQuotation = (tenantId: string, quotationNo: string) =>
    db.salesOrder.findMany({ where: { tenantId, linkedQuotationNo: quotationNo }, select: { orderNo: true } });

  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true') {
      throw new Error('Requires isolated PostgreSQL');
    }
    // The application refuses to start without these, as in production; all values are synthetic.
    Object.assign(process.env, {
      DATABASE_BASELINE_SEED: 'false',
      AUTH_SESSION_SECRET: 'portal-path-session-secret-at-least-32-chars',
      INTERNAL_SESSION_SECRET: 'portal-path-internal-secret-at-least-32-chars',
      INTERNAL_ADMIN_PASSWORD: 'portal-path-internal-admin-not-for-production-1!',
      EMAIL_CREDENTIAL_CURRENT_KEY_ID: 'path-mail-key',
      EMAIL_CREDENTIAL_KEYS_JSON: JSON.stringify({ 'path-mail-key': Buffer.alloc(32, 7).toString('base64') }),
      EMAIL_CREDENTIAL_PREVIOUS_KEY_IDS_JSON: '[]',
      EMAIL_RESTORE_GENERATION: '1',
    });
    process.env.TEST_CLEANUP_SECRET ??= 'portal-path-test-secret';
    // Loaded here because AppModule reads the secret on import, and so that the plain unit run,
    // where this suite is skipped, does not pay for the whole application.
    const { AppModule } = jest.requireActual<typeof import('../app.module')>('../app.module');
    const { TestUtilsService: fixtures } = jest.requireActual<typeof import('../test-utils/test-utils.service')>('../test-utils/test-utils.service');
    const compiled = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = compiled.createNestApplication();
    app.useGlobalFilters(app.get(ApiExceptionFilter));
    await app.init();
    db = app.get(PrismaService);
    utils = app.get(fixtures, { strict: false });
    buyer = await utils.setupU11ReferencePortal();
    otherTenant = await utils.setupU11ReferencePortal();
    // Production runs one selected tenant, and the portal documents list relies on it: its route sets
    // no tenant context of its own. Select the buyer's tenant as a single-company installation would.
    jest.spyOn(app.get(DeploymentProfileService), 'selectedTenantId', 'get').mockReturnValue(buyer.tenantId);
    const login = await signIn(buyer.portalEmail, buyer.portalPassword);
    expect(login.status).toBe(201);
    session = (login.body as { token: string }).token;
    const otherLogin = await signIn(otherTenant.portalEmail, otherTenant.portalPassword);
    expect(otherLogin.status).toBe(201);
    otherTenantSession = (otherLogin.body as { token: string }).token;
    const [quotation, order, shipment] = await Promise.all([
      db.salesQuotation.findFirstOrThrow({ where: { tenantId: buyer.tenantId, quotationNo: buyer.otherQuotationNo }, select: { id: true } }),
      db.salesOrder.findFirstOrThrow({ where: { tenantId: buyer.tenantId, orderNo: buyer.otherOrderNo }, select: { id: true } }),
      db.logShipment.findFirstOrThrow({ where: { tenantId: buyer.tenantId, shipmentNo: buyer.otherShipmentNo }, select: { id: true } }),
    ]);
    const company = await db.crmCompany.findFirstOrThrow({ where: { tenantId: buyer.tenantId, legalName: buyer.otherCompanyName }, select: { id: true } });
    const rfq = await db.salesRfq.create({ data: { tenantId: buyer.tenantId, rfqNo: foreignRfqNo, requesterCompanyId: company.id, requesterCompanyName: buyer.otherCompanyName, responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() }, select: { id: true } });
    await db.trialCase.create({ data: { tenantId: buyer.tenantId, caseNo: foreignTrialNo, status: 'open', clientCompanyId: company.id, clientCompanyName: buyer.otherCompanyName, responsibleUser: 'Synthetic', issuedAt: new Date(), timelineJson: [] } });
    foreign = { quotationId: quotation.id, orderId: order.id, shipmentId: shipment.id, rfqId: rfq.id };
  }, 120_000);

  afterAll(async () => {
    if (buyer) await utils.teardown(buyer.tenantId);
    if (otherTenant) await utils.teardown(otherTenant.tenantId);
    await app?.close();
  });

  it('signs in only with the right password and refuses a suspended membership', async () => {
    expect((await signIn(buyer.portalEmail, 'wrong-password')).status).toBe(401);
    const suspended = await signIn(buyer.suspendedEmail, buyer.suspendedPassword);
    expect(suspended.status).toBe(401);
    expect(suspended.body).toMatchObject({ message: 'No active supplier access. Contact your supplier.' });
    expect((await http().get('/portal/orders')).status).toBe(401);
  });

  it.each(['/portal', '/portal/api/v1'])('%s shows a customer only its own company on every list', async (prefix) => {
    const me = await body(`${prefix}/me`);
    expect(me).toMatchObject({ companyName: buyer.companyName, allTenantIds: [buyer.tenantId] });
    const [rfqs, orders, shipments, documents, balance, quotations, trials] = await Promise.all(
      ['rfqs', 'orders', 'shipments', 'documents', 'balance', 'quotations', 'trials'].map((list) => body(`${prefix}/${list}`)),
    ) as unknown as [
      { items: unknown[] },
      { items: Array<{ orderNo: string }> },
      { items: Array<{ shipmentNo: string; sourceUpdatedAt: string }> },
      { items: Array<{ documentNo: string; source: string }> },
      { state: string; source: string; summary: { totalDebt: string }; entries: Array<{ referenceNo: string }>; payments: unknown[] },
      { items: Array<{ quotationNo: string }> },
      { items: Array<{ caseNo: string; items: object[] }> },
    ];
    expect(orders.items.map((row) => row.orderNo)).toContain(buyer.orderNo);
    expect(shipments.items).toEqual([expect.objectContaining({ shipmentNo: buyer.shipmentNo, sourceUpdatedAt: expect.any(String) })]);
    expect(documents.items).toEqual(expect.arrayContaining([expect.objectContaining({ documentNo: buyer.fiscalDocumentNo, source: 'fiscal_document' })]));
    expect(balance).toMatchObject({ state: 'available', source: 'finance_ledger', summary: { totalDebt: '300.00' } });
    expect(balance.entries.map((row) => row.referenceNo)).toEqual([buyer.balanceReference]);
    expect(balance.payments).toHaveLength(1);
    expect(quotations.items.map((row) => row.quotationNo)).toContain(buyer.quotationNo);
    expect(trials.items.map((row) => row.caseNo)).toEqual([buyer.trialNo]);
    expect(trials.items[0]?.items[0]).not.toHaveProperty('unitPrice');
    const seen = JSON.stringify({ me, rfqs, orders, shipments, documents, balance, quotations, trials });
    for (const secret of [
      foreignRfqNo, foreignTrialNo, buyer.otherCompanyName, buyer.otherOrderNo, buyer.otherShipmentNo, buyer.otherQuotationNo, buyer.otherBalanceReference, buyer.otherFiscalDocumentNo,
      otherTenant.companyName, otherTenant.orderNo, otherTenant.shipmentNo, otherTenant.quotationNo, otherTenant.balanceReference, otherTenant.fiscalDocumentNo,
    ]) expect(seen).not.toContain(secret);
  });

  it('shows the own quotation, order and shipment in full without internal prices', async () => {
    const quotation = await body(`/portal/quotations/${buyer.quotationId}`);
    expect(quotation).toMatchObject({ quotationNo: buyer.quotationNo, status: 'sent', canAct: true, revisionNo: 1 });
    expect(JSON.stringify(quotation)).not.toMatch(/costPrice|marginPct/);
    const order = await body(`/portal/orders/${buyer.orderId}`);
    expect(order).toMatchObject({ orderNo: buyer.orderNo });
    expect(JSON.stringify(order)).not.toMatch(/costPrice|marginPct/);
    const shipment = await body(`/portal/shipments/${buyer.shipmentId}`);
    expect(shipment).toMatchObject({ source: 'shipment_ledger', dataState: 'available', canConfirmDelivery: false, linkedOrderId: buyer.orderId });
    expect(shipment.contents).toHaveLength(1);
    expect(shipment.events).toHaveLength(1);
  });

  it('answers not found for records of another company and another tenant, by direct address', async () => {
    const strangers = [
      `/portal/rfqs/${foreign.rfqId}`, `/portal/orders/${foreign.orderId}`, `/portal/shipments/${foreign.shipmentId}`, `/portal/quotations/${foreign.quotationId}`,
      `/portal/orders/${otherTenant.orderId}`, `/portal/shipments/${otherTenant.shipmentId}`, `/portal/quotations/${otherTenant.quotationId}`,
      `/portal/documents/generated_document/${otherTenant.generatedDocumentId}/download`,
      `/portal/api/v1/orders/${foreign.orderId}`, `/portal/api/v1/shipments/${foreign.shipmentId}`, `/portal/api/v1/quotations/${foreign.quotationId}`,
      `/portal/api/v1/documents/generated_document/${otherTenant.generatedDocumentId}/download`,
    ];
    for (const path of strangers) expect({ path, status: (await get(path)).status }).toEqual({ path, status: 404 });
  });

  it('changes nothing when a customer decides on a quotation of another company or tenant', async () => {
    const before = [await quotationState(foreign.quotationId), await quotationState(otherTenant.quotationId)];
    const ordersBefore = await db.salesOrder.count({ where: { tenantId: { in: [buyer.tenantId, otherTenant.tenantId] } } });
    let attempt = 0;
    for (const id of [foreign.quotationId, otherTenant.quotationId]) {
      for (const [action, data] of [['accept', {}], ['decline', { reason: 'Not mine' }], ['discuss', { message: 'Not mine' }]] as const) {
        const response = await post(`/portal/quotations/${id}/${action}`, data, session, `foreign-${attempt += 1}`);
        expect({ id, action, status: response.status }).toEqual({ id, action, status: 404 });
      }
    }
    expect([await quotationState(foreign.quotationId), await quotationState(otherTenant.quotationId)]).toEqual(before);
    expect(await db.salesOrder.count({ where: { tenantId: { in: [buyer.tenantId, otherTenant.tenantId] } } })).toBe(ordersBefore);
  });

  it('creates one request on a repeated submission and keeps it from other customers', async () => {
    const data = { notes: 'Path request', lines: [{ requestedText: 'Two precision spindles', quantity: 2, uomCode: 'pcs' }] };
    const first = await post('/portal/api/v1/rfqs', data, session, 'path-rfq');
    expect(first.status).toBeLessThan(300);
    const replay = await post('/portal/api/v1/rfqs', data, session, 'path-rfq');
    expect(replay.body).toMatchObject({ id: first.body.id, idempotentReplay: true });
    expect(await db.salesRfq.count({ where: { tenantId: buyer.tenantId, notes: 'Path request' } })).toBe(1);
    const detail = await body(`/portal/api/v1/rfqs/${first.body.id}`);
    expect(detail.lines).toEqual([expect.objectContaining({ requestedText: 'Two precision spindles' })]);
    const newer = await post('/portal/api/v1/rfqs', { lines: [{ requestedText: 'Later request', quantity: 1, uomCode: 'pcs' }] }, session, 'path-rfq-newer');
    const list = await body('/portal/rfqs') as unknown as { items: Array<{ id: string }> };
    expect(list.items.map((row) => row.id)).toEqual([newer.body.id, first.body.id]);
    const overview = await body('/portal/overview') as unknown as { summary: { openRfqs: number; outstandingBalance: string } };
    expect(overview.summary).toMatchObject({ openRfqs: 2, outstandingBalance: '300.00' });
    expect((await get(`/portal/rfqs/${first.body.id}`, otherTenantSession)).status).toBe(404);
  });

  it('records one discussion on a repeated submission', async () => {
    const before = await quotationState(buyer.quotationId);
    const data = { message: 'Please confirm the delivery window.' };
    expect((await post(`/portal/quotations/${buyer.quotationId}/discuss`, data, session, 'path-discuss')).status).toBe(201);
    const replay = await post(`/portal/quotations/${buyer.quotationId}/discuss`, data, session, 'path-discuss');
    expect(replay.body).toMatchObject({ idempotentReplay: true });
    expect(await quotationState(buyer.quotationId)).toEqual({ status: 'sent', events: before.events + 1 });
  });

  it('refuses delivery confirmation from the portal and leaves the shipment untouched', async () => {
    const response = await post(`/portal/shipments/${buyer.shipmentId}/confirm-delivery`, {});
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'PORTAL_CAPABILITY_DISABLED' });
    expect((await db.logShipment.findUniqueOrThrow({ where: { id: buyer.shipmentId }, select: { status: true } })).status).toBe('in_transit');
  });

  it('downloads the own stored PDF byte for byte, by session and by API token', async () => {
    const stored = await db.docGeneratedDocument.findUniqueOrThrow({ where: { id: buyer.generatedDocumentId }, select: { pdfContent: true } });
    const expected = createHash('sha256').update(Buffer.from(stored.pdfContent!)).digest('hex');
    const download = async (path: string, token: string) => {
      const response = await get(path, token).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
      expect(response.status).toBe(200);
      expect((response.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      return createHash('sha256').update(response.body as Buffer).digest('hex');
    };
    const path = `/portal/api/v1/documents/generated_document/${buyer.generatedDocumentId}/download`;
    expect(await download(path, session)).toBe(expected);
    const created = await post('/portal/api/v1/tokens', { name: 'Path token', expiresInDays: 1 });
    expect(created.status).toBeLessThan(300);
    const apiToken = (created.body as { token: string }).token;
    expect(await download(path, apiToken)).toBe(expected);
    const trials = await body('/portal/api/v1/trials', apiToken) as unknown as { items: Array<{ caseNo: string }> };
    expect(trials.items.map((row) => row.caseNo)).toEqual([buyer.trialNo]);
    expect((await get(`/portal/api/v1/orders/${otherTenant.orderId}`, apiToken)).status).toBe(404);
  });

  it('turns only the shown revision into exactly one order, also on a repeated acceptance', async () => {
    const proof = await proofOf(buyer.quotationId, session);
    const stale = await post(`/portal/quotations/${buyer.quotationId}/accept`, { revision: { ...proof, revisionSnapshotHash: '0'.repeat(64) } }, session, 'path-stale');
    expect(stale.status).toBe(400);
    expect(await ordersFromQuotation(buyer.tenantId, buyer.quotationNo)).toEqual([]);

    const accepted = await post(`/portal/quotations/${buyer.quotationId}/accept`, { revision: proof }, session, 'path-accept');
    expect(accepted.status).toBe(201);
    const orderNo = (accepted.body as { salesOrderNo: string }).salesOrderNo;
    expect(orderNo).toBeTruthy();
    const replay = await post(`/portal/quotations/${buyer.quotationId}/accept`, { revision: proof }, session, 'path-accept');
    expect(replay.body).toMatchObject({ salesOrderNo: orderNo, idempotentReplay: true });
    const anotherClick = await post(`/portal/quotations/${buyer.quotationId}/accept`, { revision: proof }, session, 'path-accept-again');
    expect(anotherClick.status).toBe(404);

    expect(await ordersFromQuotation(buyer.tenantId, buyer.quotationNo)).toEqual([{ orderNo }]);
    const orders = await body('/portal/orders') as unknown as { items: Array<{ orderNo: string }> };
    expect(orders.items.filter((row) => row.orderNo === orderNo)).toHaveLength(1);
    expect((await quotationState(buyer.quotationId)).status).toBe('accepted');
  });

  // Runs on the order the acceptance above created. The company's confirmation and the receivable are
  // the real ones. The shipment row is written directly, because a real outbound shipment needs received
  // and allocated stock, which this fixture does not have; what it proves is that the portal follows it.
  it('follows the accepted order to its own balance and shipment', async () => {
    const { id: orderId, orderNo } = await db.salesOrder.findFirstOrThrow({ where: { tenantId: buyer.tenantId, linkedQuotationNo: buyer.quotationNo }, select: { id: true, orderNo: true } });
    const seen = await body(`/portal/orders/${orderId}`);
    expect(seen).toMatchObject({ paymentSummary: { state: 'unavailable' }, shipments: [] });
    const balanceRows = async () => (await body('/portal/balance') as unknown as { entries: Array<{ orderId: string; referenceNo: string; openAmount: string; originalAmount: string }> }).entries;
    expect((await balanceRows()).filter((row) => row.orderId === orderId)).toEqual([]);

    // The fixture hands out no staff session, so the company's step goes through the service behind the route.
    const { SalesOrdersService: orders } = jest.requireActual<typeof import('../sales-orders/sales-orders.service')>('../sales-orders/sales-orders.service');
    const manager = await db.authUser.findFirstOrThrow({ where: { tenantId: buyer.tenantId, login: { startsWith: 'u15-sales-' } }, select: { id: true, login: true, displayName: true } });
    await app.get(TenantContextService).run(buyer.tenantId, () => app.get(orders, { strict: false }).confirmOrder(orderId, { ...manager, tenantId: buyer.tenantId, roles: ['sales_manager'], permissions: ['sales_order.manage'] }));

    const order = await body(`/portal/orders/${orderId}`) as unknown as { status: string; totalAmount: string; currencyCode: string; paymentSummary: { state: string; source: string; total: string; paid: string; outstanding: string } };
    const total = Number(order.totalAmount.replace(/[^0-9.]/g, '')).toFixed(2);
    expect(Number(total)).toBeGreaterThan(0);
    expect(order).toMatchObject({ status: 'confirmed', paymentSummary: { state: 'available', source: 'finance_ledger', total, paid: '0.00', outstanding: total } });
    expect((await balanceRows()).filter((row) => row.orderId === orderId)).toEqual([expect.objectContaining({ referenceNo: orderNo, originalAmount: total, openAmount: total })]);

    const shipment = await db.logShipment.create({ data: {
      tenantId: buyer.tenantId, shipmentNo: `SHP-PATH-${orderNo}`, status: 'in_transit', routeLabel: 'Synthetic route', logisticsOwner: 'Synthetic', linkedSalesOrderNo: orderNo,
      etaDate: '2026-12-01', trackingRef: 'TRK-PATH', mode: 'air', carrierName: 'Synthetic carrier', fromLocation: 'Hamburg, DE', toLocation: 'Tel Aviv, IL',
      customsState: 'cleared', completionSummary: '', nextAction: 'Await delivery', milestonesJson: [], loadsJson: [], receiptsJson: [], summaryJson: {}, timelineJson: [], direction: 'outbound', sourceSalesOrderId: orderId,
    } });
    await db.logShipmentLine.create({ data: { tenantId: buyer.tenantId, shipmentId: shipment.id, description: 'Synthetic accepted item', quantity: '2.000000', customerDispatchedQty: '2.000000', uom: 'pcs', status: 'customer_dispatched', sourceEvidenceJson: { sourceSalesOrderId: orderId } } });

    const withShipment = await body(`/portal/orders/${orderId}`) as unknown as { shipments: Array<{ id: string }> };
    expect(withShipment.shipments.map((row) => row.id)).toEqual([shipment.id]);
    const shown = await body(`/portal/shipments/${shipment.id}`);
    expect(shown).toMatchObject({ linkedOrderId: orderId, linkedOrderNo: orderNo, canConfirmDelivery: false, source: 'shipment_ledger' });
    expect(shown.contents).toEqual([expect.objectContaining({ productName: 'Synthetic accepted item', quantity: 2, uom: 'pcs' })]);
    const listed = await body('/portal/shipments') as unknown as { items: Array<{ id: string }> };
    expect(listed.items.map((row) => row.id)).toContain(shipment.id);
    expect((await get(`/portal/shipments/${shipment.id}`, otherTenantSession)).status).toBe(404);
  });

  it('records a refusal without an order and accepts nothing afterwards', async () => {
    const { quotationId, tenantId, quotationNo } = otherTenant;
    const proof = await proofOf(quotationId, otherTenantSession);
    const declined = await post(`/portal/quotations/${quotationId}/decline`, { reason: 'Price too high', revision: proof }, otherTenantSession, 'path-decline');
    expect(declined.status).toBe(201);
    const replay = await post(`/portal/quotations/${quotationId}/decline`, { reason: 'Price too high', revision: proof }, otherTenantSession, 'path-decline');
    expect(replay.body).toMatchObject({ idempotentReplay: true });
    expect((await quotationState(quotationId)).status).toBe('rejected');
    const late = await post(`/portal/quotations/${quotationId}/accept`, { revision: proof }, otherTenantSession, 'path-late-accept');
    expect(late.status).toBe(404);
    expect(await ordersFromQuotation(tenantId, quotationNo)).toEqual([]);
  });

  it('allows an active unbound member to submit and recover only its own RFQ receipt', async () => {
    const original = await db.portalUserTenant.findFirstOrThrow({
      where: { tenantId: buyer.tenantId, portalUser: { email: buyer.portalEmail } },
    });
    const other = await db.portalUserTenant.findFirstOrThrow({
      where: { tenantId: buyer.tenantId, portalUser: { email: buyer.suspendedEmail } },
    });
    const key = 'path-unbound-rfq';
    const data = { lines: [{ requestedText: 'Synthetic request with unknown quantity' }] };
    const forgetTransportReceipt = () => db.portalApiIdempotencyKey.deleteMany({
      where: { tenantId: buyer.tenantId, portalUserId: original.portalUserId,
        keyHash: createHash('sha256').update(key).digest('hex') },
    });
    try {
      for (const member of [original, other]) {
        await db.portalUserTenant.update({
          where: { id: member.id }, data: { companyId: null, canPlaceOrders: true, status: 'active' },
        });
      }
      const secondLogin = await signIn(buyer.suspendedEmail, buyer.suspendedPassword).expect(201);
      const secondSession = (secondLogin.body as { token: string }).token;
      const first = await post('/portal/api/v1/rfqs', data, session, key).expect(200);
      const firstId = (first.body as { id: string }).id;
      expect(await db.salesRfq.findUniqueOrThrow({ where: { id: firstId }, include: { lines: true } })).toMatchObject({
        requesterCompanyId: null, lines: [{ quantity: null }],
      });

      const second = await post('/portal/api/v1/rfqs', data, secondSession, key).expect(200);
      const secondId = (second.body as { id: string }).id;
      expect(secondId).not.toBe(firstId);
      await forgetTransportReceipt();
      const recovered = await post('/portal/api/v1/rfqs', data, session, key).expect(200);
      expect(recovered.body).toEqual(first.body);

      for (const token of [session, secondSession]) {
        expect(await body('/portal/rfqs', token)).toEqual({ items: [] });
        await get(`/portal/rfqs/${firstId}`, token).expect(404);
        await http().post(`/portal/rfqs/${firstId}/attachments`).auth(token, { type: 'bearer' })
          .attach('file', Buffer.from('synthetic attachment'), { filename: 'unbound.txt', contentType: 'text/plain' })
          .expect(404);
      }

      const capture = await db.captureRecord.findFirstOrThrow({
        where: { tenantId: buyer.tenantId, sourceType: 'portal', primaryEntityId: firstId },
      });
      const total = await db.salesRfq.count({ where: { tenantId: buyer.tenantId } });
      await db.captureRecord.update({ where: { id: capture.id }, data: { primaryEntityId: secondId } });
      await forgetTransportReceipt();
      await post('/portal/api/v1/rfqs', data, session, key).expect(404);
      expect(await db.salesRfq.count({ where: { tenantId: buyer.tenantId } })).toBe(total);
    } finally {
      for (const { id, companyId, canPlaceOrders, status } of [original, other]) {
        await db.portalUserTenant.update({ where: { id }, data: { companyId, canPlaceOrders, status } });
      }
    }
  });

});
