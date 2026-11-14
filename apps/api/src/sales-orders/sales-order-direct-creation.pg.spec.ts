import { randomUUID } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { directAcceptanceSourceIdentity, directAcceptanceTarget } from '../../test/fixtures/sales-order-direct-acceptance.fixture';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { AuditService } from '../users/audit.service';
import { directOrderLegacyRequestHash } from './sales-order-direct-operation';
import { SalesOrdersService } from './sales-orders.service';
import {
  normalizeSourceReference,
  SOURCE_REFERENCE_SQL_EXPRESSION,
} from './sales-order-source-reference';
import type { CreateDirectSalesOrderInput } from './sales-orders.types';

/**
 * BUG-205 against a real PostgreSQL.
 *
 * The unit specs prove the decision function; this proves the boundary where it
 * actually lives. Two things can only be shown here: that concurrent attempts
 * serialize through the advisory lock rather than both inserting, and that the
 * SQL form of the normalization rule and its TypeScript form agree. The second
 * matters because they have already drifted once — the query was written
 * against snake_case columns this schema does not have, and every unit test
 * still passed, because they only compared the query text.
 */

jest.setTimeout(120_000);

const describePostgres =
  process.env.U19_SALES_ORDER_DIRECT_PG_TESTS === 'true' &&
  process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('direct sales-order duplicate boundary (BUG-205)', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const foreignCustomerId = randomUUID();
  const foreignActorId = randomUUID();
  const foreignContext = { getTenantId: () => foreignTenantId };
  const foreignActor: AuthUser = { id: foreignActorId, tenantId: foreignTenantId, login: `bug205-foreign-${foreignActorId}@example.test`, displayName: 'BUG205 foreign actor', roles: ['sales_manager'], permissions: ['sales_order.manage'] };
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'bug205-direct-pg@example.test',
    displayName: 'BUG-205 Direct PG User',
    roles: ['sales_manager'],
    permissions: ['sales_order.manage'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  const originalBaselineSeed = process.env.DATABASE_BASELINE_SEED;

  let prisma: PrismaService;
  let service: SalesOrdersService;
  let connected = false;
  let customerA = '';
  let customerB = '';

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    // The demo baseline would write orders this spec then has to reason around.
    process.env.DATABASE_BASELINE_SEED = 'false';

    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;

    // Optional acceptance receipt leaves the legacy CI opt-in unchanged. It is
    // durable before writes and contains synthetic identities, never secrets.
    if (process.env.BUG205_PG_RECEIPT) {
      const target = directAcceptanceTarget();
      expect(process.env.DATABASE_URL).toBe(target.url);
      const [{ database }] = await prisma.$queryRawUnsafe<Array<{ database: string }>>('SELECT current_database() AS database');
      expect(database).toBe('bug205_20261002');
      expect(await prisma.tenant.count()).toBe(0);
      writeProbeReceipt('provisional');
    }

    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'BUG-205 Direct PG Tenant',
        slug: `bug205-direct-pg-${tenantId}`,
        defaultCurrency: 'USD',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });

    customerA = randomUUID();
    customerB = randomUUID();
    await prisma.crmCompany.createMany({
      data: [
        {
          id: customerA,
          tenantId,
          legalName: 'Corvex Ltd',
          displayName: 'Corvex',
          updatedAt: new Date(),
        },
        {
          id: customerB,
          tenantId,
          legalName: 'Another Buyer Ltd',
          displayName: 'Another Buyer',
          updatedAt: new Date(),
        },
      ],
    });
    await prisma.tenant.create({ data: { id: foreignTenantId, name: 'BUG205 owned foreign probe', slug: `bug205-foreign-${foreignTenantId}`, isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await prisma.authUser.create({ data: { id: foreignActorId, tenantId: foreignTenantId, login: foreignActor.login, displayName: foreignActor.displayName, rolesJson: foreignActor.roles, permissionsJson: foreignActor.permissions } });
    await prisma.crmCompany.create({ data: { id: foreignCustomerId, tenantId: foreignTenantId, legalName: 'BUG205 owned foreign buyer', displayName: 'BUG205 owned foreign buyer' } });

    service = new SalesOrdersService(
      prisma,
      {} as never,
      new AuditService(prisma, tenantContext as never, {
        get: () => null,
      } as never),
      { refreshOrderMargins: async () => undefined } as never,
      {
        createAlert: async () => undefined,
        resolveByEntity: async () => undefined,
      } as never,
      tenantContext as never,
      { notifyOrderStatusChange: async () => undefined } as never,
      {
        createHandoff: async () => null,
        cancelPendingForEntity: async () => 0,
      } as never,
    );
    await service.onModuleInit();
  });

  afterEach(async () => {
    if (!connected) return;
    const where = { tenantId: { in: [tenantId, foreignTenantId] } };
    const orders = await prisma.salesOrder.findMany({ where, select: { id: true } });
    const operations = await prisma.salesOrderDirectOperation.findMany({ where });
    expect(operations.every((entry) => entry.salesOrderId && orders.some((order) => order.id === entry.salesOrderId))).toBe(true);
    // Audit is genuinely persisted here; other collaborators are deliberately
    // fake service-level collaborators. HTTP/browser proof uses the real app.
    const deadline = Date.now() + 10_000;
    let audits = 0;
    do {
      audits = await prisma.authAuditEvent.count({ where: { ...where, action: 'sales_order.created_direct' } });
      if (audits === orders.length) break;
      await new Promise((done) => setTimeout(done, 25));
    } while (Date.now() < deadline);
    expect(audits).toBe(orders.length);
  });

  afterAll(async () => {
    try {
      if (!connected) return;
      const owned = { tenantId: { in: [tenantId, foreignTenantId] } };
      await prisma.handoff.deleteMany({ where: owned });
      await prisma.salesOrderDirectOperation.deleteMany({ where: owned });
      await prisma.authAuditEvent.deleteMany({ where: owned });
      await prisma.salesOrder.deleteMany({ where: owned });
      await prisma.crmCompany.deleteMany({ where: owned });
      await prisma.authUser.deleteMany({ where: owned });
      await prisma.emailSecurityState.deleteMany({ where: owned });
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, foreignTenantId] } } });
      const tables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId'`);
      const cleanup: Record<string, number> = {};
      for (const { table_name: table } of tables) {
        expect(table).toMatch(/^[a-zA-Z0-9_]+$/);
        const [row] = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT COUNT(*) AS count FROM "${table}" WHERE "tenantId"::text IN ($1, $2)`, tenantId, foreignTenantId);
        cleanup[table] = Number(row!.count);
      }
      cleanup.tenants = await prisma.tenant.count({ where: { id: { in: [tenantId, foreignTenantId] } } });
      expect(Object.values(cleanup).every((count) => count === 0)).toBe(true);
      writeProbeReceipt('cleaned', cleanup);
    } finally {
      if (connected) await prisma.$disconnect();
      connected = false;
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
      process.env.DATABASE_BASELINE_SEED = originalBaselineSeed;
    }
  });

  /**
   * A fresh service per case. The service caches each tenant's orders in memory,
   * and a stale bucket would let a later case read a row a previous one wrote —
   * hiding exactly the database-level behaviour this suite exists to check.
   */
  function writeProbeReceipt(status: 'provisional' | 'cleaned', cleanup?: Record<string, number>) {
    const path = process.env.BUG205_PG_RECEIPT;
    if (!path) return;
    const receipt = { version: 1, status, ...directAcceptanceSourceIdentity(), databaseTarget: directAcceptanceTarget().target, tenantIds: [tenantId, foreignTenantId], foreignCustomerId, foreignActorId, cleanup };
    writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
  }

  function freshService(context = tenantContext): SalesOrdersService {
    return new SalesOrdersService(
      prisma,
      {} as never,
      new AuditService(prisma, context as never, {
        get: () => null,
      } as never),
      { refreshOrderMargins: async () => undefined } as never,
      {
        createAlert: async () => undefined,
        resolveByEntity: async () => undefined,
      } as never,
      context as never,
      { notifyOrderStatusChange: async () => undefined } as never,
      {
        createHandoff: async () => null,
        cancelPendingForEntity: async () => 0,
      } as never,
    );
  }

  function input(
    over: Partial<CreateDirectSalesOrderInput> = {},
  ): CreateDirectSalesOrderInput {
    return {
      customerCompanyName: 'Corvex',
      customerCompanyId: customerA,
      responsibleUser: actor.displayName,
      responsibleUserId: actor.id,
      currencyCode: 'USD',
      paymentTerms: 'Net 60',
      incoterm: 'EXW',
      sourceType: 'manual_commitment',
      sourceReference: `PO-${randomUUID()}`,
      approvalContext: {
        decision: 'not_required',
        reason: 'Contracted terms',
      },
      lines: [
        {
          requestedText: 'FOPM004004M',
          quantity: 2,
          uom: 'pcs',
          unitPrice: 199,
        },
      ],
      ...over,
    } as CreateDirectSalesOrderInput;
  }

  const ordersFor = (companyId: string, reference: string) =>
    prisma.salesOrder.count({
      where: {
        tenantId,
        companyId,
        sourceReferenceNormalized: normalizeSourceReference(reference)!,
      },
    });

  it('rejects a live foreign company and isolates identical tenant-local keys and references', async () => {
    const reference = `TENANT-${randomUUID()}`;
    const key = `tenant-${randomUUID()}`;
    const before = { orders: await prisma.salesOrder.count({ where: { tenantId: { in: [tenantId, foreignTenantId] } } }), operations: await prisma.salesOrderDirectOperation.count({ where: { tenantId: { in: [tenantId, foreignTenantId] } } }) };
    await expect(freshService().createDirect(input({ customerCompanyId: foreignCustomerId, sourceReference: reference }), actor, key)).rejects.toMatchObject({ response: { statusCode: 400, message: 'customerCompanyId must belong to this organization' } });
    expect(await prisma.salesOrder.count({ where: { tenantId: { in: [tenantId, foreignTenantId] } } })).toBe(before.orders);
    expect(await prisma.salesOrderDirectOperation.count({ where: { tenantId: { in: [tenantId, foreignTenantId] } } })).toBe(before.operations);
    const first = await freshService().createDirect(input({ sourceReference: reference }), actor, key);
    const foreignPayload = input({ customerCompanyId: foreignCustomerId, responsibleUserId: foreignActorId, responsibleUser: foreignActor.displayName, sourceReference: reference });
    const other = await freshService(foreignContext).createDirect(foreignPayload, foreignActor, key);
    expect(other.order.id).not.toBe(first.order.id);
    const replay = await freshService(foreignContext).createDirect(foreignPayload, foreignActor, key);
    expect(replay.order.id).toBe(other.order.id);
    expect((replay as { replayed?: boolean }).replayed).toBe(true);
    for (const [tid, id] of [[tenantId, first.order.id], [foreignTenantId, other.order.id]]) {
      expect(await prisma.salesOrder.count({ where: { tenantId: tid, id } })).toBe(1);
      expect(await prisma.salesOrderDirectOperation.count({ where: { tenantId: tid, salesOrderId: id } })).toBe(1);
    }
  });

  it('reports actual PostgreSQL uniqueness without inventing a unique source boundary', async () => {
    const indexes = await prisma.$queryRawUnsafe<Array<{ tablename: string; indexdef: string }>>(`SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('sales_orders', 'sales_order_direct_operations')`);
    const operation = indexes.find((entry) => entry.tablename === 'sales_order_direct_operations' && entry.indexdef.includes('"operationKeyHash"'));
    const source = indexes.find((entry) => entry.tablename === 'sales_orders' && entry.indexdef.includes('"sourceReferenceNormalized"'));
    const number = indexes.find((entry) => entry.tablename === 'sales_orders' && entry.indexdef.includes('"orderNo"'));
    expect(operation?.indexdef).toContain('CREATE UNIQUE INDEX');
    expect(source?.indexdef).toContain('CREATE INDEX');
    expect(source?.indexdef).not.toContain('UNIQUE');
    expect(number?.indexdef).toContain('CREATE UNIQUE INDEX');
  });

  it('replays whitespace-collapsed and case-folded sources with the canonical identity', async () => {
    const reference = `PO ${randomUUID()}`;
    const first = await freshService().createDirect(input({ sourceReference: reference }), actor, randomUUID());
    const replay = await freshService().createDirect(input({ sourceReference: `  ${reference.toLowerCase().replace(' ', '    ')}  ` }), actor, randomUUID());
    expect((replay as { replayed?: boolean }).replayed).toBe(true);
    expect(replay.order.id).toBe(first.order.id);
    expect(replay.order.orderNo).toBe(first.order.orderNo);
    expect(await ordersFor(customerA, reference)).toBe(1);
    expect(await prisma.salesOrderDirectOperation.count({ where: { tenantId, salesOrderId: first.order.id } })).toBe(2);
  });

  it('serializes two concurrent same-key calls into one order and one replay', async () => {
    const reference = `PO-${randomUUID()}`;
    const payload = input({ sourceReference: reference });
    const key = `same-key-${randomUUID()}`;
    const service = freshService();

    const [first, second] = await Promise.all([
      service.createDirect(payload, actor, key),
      service.createDirect(payload, actor, key),
    ]);

    expect(second.order.id).toBe(first.order.id);
    expect(second.order.orderNo).toBe(first.order.orderNo);
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
    await expect(
      prisma.salesOrderDirectOperation.count({
        where: { tenantId, actorUserId: actor.id, salesOrderId: first.order.id },
      }),
    ).resolves.toBe(1);
  });

  it('replays two concurrent fresh-key creates with identical payloads as one canonical order', async () => {
    const reference = `PO-${randomUUID()}`;
    const payload = input({ sourceReference: reference });
    const service = freshService();

    const results = await Promise.allSettled([
      service.createDirect(payload, actor, `race-a-${randomUUID()}`),
      service.createDirect(payload, actor, `race-b-${randomUUID()}`),
    ]);

    expect(results.filter((result) => result.status === 'rejected')).toEqual(
      [],
    );
    const orders = results.map((result) => {
      if (result.status !== 'fulfilled') throw result.reason;
      return result.value.order;
    });
    expect(orders[1]?.id).toBe(orders[0]?.id);
    expect(orders[1]?.orderNo).toBe(orders[0]?.orderNo);
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
    await expect(
      prisma.salesOrderDirectOperation.count({
        where: { tenantId, actorUserId: actor.id, salesOrderId: orders[0]?.id },
      }),
    ).resolves.toBe(2);
  });

  it('returns a canonical 409 when a fresh key carries a conflicting payload', async () => {
    const reference = `PO-${randomUUID()}`;
    const service = freshService();
    const first = await service.createDirect(
      input({ sourceReference: reference }),
      actor,
      `conflict-first-${randomUUID()}`,
    );

    await expect(
      freshService().createDirect(
        input({
          sourceReference: reference,
          lines: [
            { requestedText: 'FOPM004004M', quantity: 9, uom: 'pcs', unitPrice: 199 },
          ],
        }),
        actor,
        `conflict-second-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SALES_ORDER_SOURCE_CONFLICT',
        salesOrderId: first.order.id,
        orderNo: first.order.orderNo,
      },
    });
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
    expect(await prisma.salesOrderDirectOperation.count({ where: { tenantId, salesOrderId: first.order.id } })).toBe(1);
  });

  it('allocates distinct numbers for concurrent, different customer orders', async () => {
    const firstReference = `PO-${randomUUID()}`;
    const secondReference = `PO-${randomUUID()}`;

    // Separate service instances deliberately begin with stale, identical
    // in-memory snapshots. The number uniqueness guarantee must come from the
    // PostgreSQL transaction, not one process-local cache.
    const results = await Promise.allSettled([
      freshService().createDirect(
        input({ sourceReference: firstReference }),
        actor,
        `number-a-${randomUUID()}`,
      ),
      freshService().createDirect(
        input({
          sourceReference: secondReference,
          customerCompanyId: customerB,
        }),
        actor,
        `number-b-${randomUUID()}`,
      ),
    ]);

    expect(results.filter((result) => result.status === 'rejected')).toEqual(
      [],
    );
    const orders = results.map((result) => {
      if (result.status !== 'fulfilled') throw result.reason;
      return result.value.order;
    });
    expect(new Set(orders.map((order) => order.orderNo)).size).toBe(2);
    expect(orders.map((order) => order.orderNo)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^SO-\d{4}-\d{4,}$/),
        expect.stringMatching(/^SO-\d{4}-\d{4,}$/),
      ]),
    );
    await expect(
      prisma.salesOrder.count({
        where: { tenantId, id: { in: orders.map((order) => order.id) } },
      }),
    ).resolves.toBe(2);
  });

  it('replays a repeat that arrives after the first call has committed', async () => {
    const reference = `PO-${randomUUID()}`;
    const payload = input({ sourceReference: reference });
    const key = `sequential-${randomUUID()}`;

    const first = await freshService().createDirect(payload, actor, key);
    // A different instance, so the answer cannot come from memory.
    const replay = await freshService().createDirect(payload, actor, key);

    expect(replay.order.id).toBe(first.order.id);
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
  });

  it('saves exactly one handoff for an order, whatever repeats of its creation arrive', async () => {
    // A genuine second person: a handoff to oneself is a deliberate no-op and would prove nothing.
    const owner = { id: randomUUID(), displayName: `BUG-205 Handoff Owner ${randomUUID()}` };
    await prisma.authUser.create({ data: { id: owner.id, tenantId, login: `${owner.id}@example.test`, email: `${owner.id}@example.test`, displayName: owner.displayName, rolesJson: ['sales_manager'], permissionsJson: ['sales_order.manage'] } });
    const audit = new AuditService(prisma, tenantContext as never, { get: () => null } as never);
    const withRealHandoffs = () => new SalesOrdersService(
      prisma,
      {} as never,
      audit,
      { refreshOrderMargins: async () => undefined } as never,
      { createAlert: async () => undefined, resolveByEntity: async () => undefined } as never,
      tenantContext as never,
      { notifyOrderStatusChange: async () => undefined } as never,
      new HandoffsService(prisma, tenantContext as never, audit),
    );
    const savedHandoffs = (entityId: string) => prisma.handoff.findMany({
      where: { tenantId, entityType: 'sales_order', entityId },
      select: { id: true, status: true, toUserId: true },
    });
    const orderInput = () => input({ sourceReference: `PO-${randomUUID()}`, responsibleUser: owner.displayName, responsibleUserId: owner.id });
    const payload = orderInput();
    const key = `handoff-${randomUUID()}`;
    const service = withRealHandoffs();

    const [first, concurrent] = await Promise.all([service.createDirect(payload, actor, key), service.createDirect(payload, actor, key)]);
    expect(concurrent.order.id).toBe(first.order.id);
    // A new instance with the same key, and a new key for the same document: both are replays.
    expect((await withRealHandoffs().createDirect(payload, actor, key)).replayed).toBe(true);
    expect((await withRealHandoffs().createDirect(payload, actor, `handoff-${randomUUID()}`)).replayed).toBe(true);
    const other = await withRealHandoffs().createDirect(orderInput(), actor, `handoff-${randomUUID()}`);
    expect(other.order.id).not.toBe(first.order.id);

    // The handoff is written after the answer. Wait for both, then watch a moment longer, so that a
    // late write from a repeat is caught. This cannot rule out a write delayed beyond that moment.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && ((await savedHandoffs(first.order.id)).length === 0 || (await savedHandoffs(other.order.id)).length === 0)) {
      await new Promise((done) => setTimeout(done, 25));
    }
    await new Promise((done) => setTimeout(done, 500));
    expect(await savedHandoffs(first.order.id)).toEqual([expect.objectContaining({ status: 'pending', toUserId: owner.id })]);
    expect(await savedHandoffs(other.order.id)).toEqual([expect.objectContaining({ status: 'pending', toUserId: owner.id })]);
  });

  it('safely replays a pre-approval-reason fingerprint only when the stored reason matches', async () => {
    const reference = `PO-${randomUUID()}`;
    const payload = input({ sourceReference: reference });
    const idempotencyKey = `legacy-hash-${randomUUID()}`;
    const first = await freshService().createDirect(
      payload,
      actor,
      idempotencyKey,
    );
    await prisma.salesOrderDirectOperation.updateMany({
      where: { tenantId, salesOrderId: first.order.id },
      data: { requestHash: directOrderLegacyRequestHash(payload) },
    });

    const sameKeyReplay = await freshService().createDirect(
      payload,
      actor,
      idempotencyKey,
    );
    expect(sameKeyReplay.order.id).toBe(first.order.id);
    expect((sameKeyReplay as { replayed?: boolean }).replayed).toBe(true);

    const freshKeyReplay = await freshService().createDirect(
      payload,
      actor,
      `legacy-hash-fresh-${randomUUID()}`,
    );
    expect(freshKeyReplay.order.id).toBe(first.order.id);
    expect((freshKeyReplay as { replayed?: boolean }).replayed).toBe(true);

    await expect(
      freshService().createDirect(
        input({
          sourceReference: reference,
          approvalContext: {
            decision: 'not_required',
            reason: 'Changed rationale',
          },
        }),
        actor,
        `legacy-hash-conflict-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SALES_ORDER_SOURCE_CONFLICT',
        salesOrderId: first.order.id,
      },
    });
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
  });

  it('refuses a key reused with a different request', async () => {
    const reference = `PO-${randomUUID()}`;
    const key = `reused-${randomUUID()}`;
    const service = freshService();

    await service.createDirect(input({ sourceReference: reference }), actor, key);

    await expect(
      service.createDirect(
        input({
          sourceReference: reference,
          lines: [
            { requestedText: 'FOPM004004M', quantity: 9, uom: 'pcs', unitPrice: 199 },
          ],
        }),
        actor,
        key,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
  });

  it('scopes the boundary to one customer', async () => {
    // Two buyers may each number a purchase order 96043195.
    const reference = `PO-${randomUUID()}`;
    const service = freshService();

    await service.createDirect(
      input({ sourceReference: reference }),
      actor,
      `cust-a-${randomUUID()}`,
    );
    const other = await service.createDirect(
      input({ sourceReference: reference, customerCompanyId: customerB }),
      actor,
      `cust-b-${randomUUID()}`,
    );

    expect(other.order.companyId).toBe(customerB);
    await expect(ordersFor(customerA, reference)).resolves.toBe(1);
    await expect(ordersFor(customerB, reference)).resolves.toBe(1);
  });

  it('keeps a hyphenated number a separate document', async () => {
    const stem = randomUUID().slice(0, 8);
    const service = freshService();

    await service.createDirect(
      input({ sourceReference: `96${stem}195` }),
      actor,
      `plain-${randomUUID()}`,
    );
    const hyphenated = await service.createDirect(
      input({ sourceReference: `96-${stem}-195` }),
      actor,
      `hyphenated-${randomUUID()}`,
    );

    expect(hyphenated.order.sourceReference).toBe(`96-${stem}-195`);
    await expect(ordersFor(customerA, `96${stem}195`)).resolves.toBe(1);
    await expect(ordersFor(customerA, `96-${stem}-195`)).resolves.toBe(1);
  });

  it('writes the canonical form the service compares by', async () => {
    const reference = `  PO   ${randomUUID().toUpperCase()}  `;
    const created = await freshService().createDirect(
      input({ sourceReference: reference }),
      actor,
      `canonical-${randomUUID()}`,
    );

    const [row] = await prisma.salesOrder.findMany({
      where: { id: created.order.id },
      select: { sourceReference: true, sourceReferenceNormalized: true },
    });
    // Stored as typed, compared in canonical form.
    expect(row?.sourceReference).toBe(reference.trim());
    expect(row?.sourceReferenceNormalized).toBe(
      normalizeSourceReference(reference),
    );
  });

  it('agrees with the SQL rule the migration backfilled with', async () => {
    // The backfill and the service must answer identically, or a row written
    // before the migration would be invisible to the duplicate lookup that a
    // row written after it lands in.
    const references = [
      '96043195',
      '  96043195  ',
      'PO   96043195',
      'po 96043195',
      '96-043-195',
      'AB/12 34',
    ];

    for (const reference of references) {
      const rows = await prisma.$queryRawUnsafe<{ normalized: string }[]>(
        `SELECT ${SOURCE_REFERENCE_SQL_EXPRESSION} AS "normalized"
         FROM (SELECT $1::text AS "sourceReference") AS probe`,
        reference,
      );
      expect(rows[0]?.normalized).toBe(normalizeSourceReference(reference));
    }
  });

  it('finds historical tab/newline padding preserved by the migration btrim', async () => {
    const reference = `PO-${randomUUID()}`;
    const canonical = normalizeSourceReference(reference)!;
    const historicalReference = `\t${reference}\r\n`;
    const [legacy] = await prisma.$queryRawUnsafe<{ normalized: string }[]>(
      `SELECT ${SOURCE_REFERENCE_SQL_EXPRESSION} AS "normalized"
       FROM (SELECT $1::text AS "sourceReference") AS probe`,
      historicalReference,
    );
    const legacyNormalized = legacy?.normalized;
    expect(legacyNormalized).toBe(` ${canonical} `);
    expect(legacyNormalized).not.toBe(canonical);

    const existing = await freshService().createDirect(
      input({ sourceReference: reference }),
      actor,
      `historical-edge-${randomUUID()}`,
    );
    // Simulate a row backfilled by the already-applied migration: the source
    // value had edge controls and no BUG-205 operation fingerprint exists.
    await prisma.salesOrderDirectOperation.deleteMany({
      where: { tenantId, salesOrderId: existing.order.id },
    });
    await prisma.salesOrder.update({
      where: { id: existing.order.id },
      data: {
        sourceReference: historicalReference,
        sourceReferenceNormalized: legacyNormalized,
      },
    });

    await expect(
      freshService().createDirect(
        input({ sourceReference: reference }),
        actor,
        `historical-edge-retry-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'SALES_ORDER_SOURCE_DUPLICATE',
        salesOrderId: existing.order.id,
        orderNo: existing.order.orderNo,
      },
    });
    await expect(
      prisma.salesOrder.count({
        where: {
          tenantId,
          companyId: customerA,
          origin: 'direct',
          sourceReference: { in: [historicalReference, reference] },
        },
      }),
    ).resolves.toBe(1);
  });
});
