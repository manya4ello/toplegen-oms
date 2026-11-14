import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { normalizeICountDocument } from '../icount/icount-document';
import { SyncService } from './sync.service';

const enabled = process.env.ICOUNT_SYNC_PG_TESTS === 'true';
const testPostgresUrl = process.env.TEST_POSTGRES_URL;
if (enabled && (!testPostgresUrl || !['127.0.0.1', 'localhost'].includes(new URL(testPostgresUrl).hostname))) throw new Error('Disposable localhost PostgreSQL required');
const pg = enabled ? describe : describe.skip;
jest.setTimeout(90_000);
pg('PR43 tenant identity and bounded single-instance sync', () => {
  const oldUrl = process.env.DATABASE_URL, oldAuto = process.env.DATABASE_AUTO_CONNECT;
  const tenants = [`icount43-${randomUUID()}`, `icount43-${randomUUID()}`];
  let db: PrismaService;
  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl; process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService({ getTenantId: () => tenants[0] } as never); await db.connectIfConfigured();
  });
  afterAll(async () => {
    if (db) {
      await db.externalSyncLog.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.fiscalDocument.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.crmCompanyRole.deleteMany({ where: { company: { tenantId: { in: tenants } } } });
      await db.crmCompany.deleteMany({ where: { tenantId: { in: tenants } } }); await db.$disconnect();
    }
    if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl;
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  const document = (number: number) => normalizeICountDocument({ doctype: 'invoice', docnum: number, dateissued: '2026-11-01',
    currency_code: 'ILS', totalwithvat: '100', totalpaid: '0', remainingsum: '100', is_cancelled: false });
  const service = (getDocuments: jest.Mock, database = db) => new SyncService(database, {
    authenticate: jest.fn().mockResolvedValue({ apiToken: 'synthetic-token' }), getDocuments,
    getLedgerClientIds: jest.fn().mockResolvedValue([]), getClientLedger: jest.fn(),
  } as never, { getCredentials: jest.fn().mockResolvedValue({ apiToken: 'synthetic-token' }), touchLastSync: jest.fn() } as never, { reloadFromPrisma: jest.fn() } as never);

  it('refuses overlapping work after the first provider-entered barrier even beyond one hour, and always settles both', async () => {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    const providerEntered = new Promise<void>((done) => { entered = done; });
    const read = jest.fn(async () => { entered(); await gate; return { status: true, docs: [] }; });
    const sync = service(read);
    const first = sync.runSync(tenants[0]!, ['documents']);
    let second: Promise<unknown> | undefined;
    try {
      await Promise.race([providerEntered, first.then(
        () => { throw new Error('First run finished before provider barrier'); },
        (error: unknown) => { throw error; },
      )]);
      const actualNow = Date.now;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(actualNow() + 61 * 60_000);
      try {
        second = sync.runSync(tenants[0]!, ['documents']).catch((error: unknown) => error);
        const refused = await second;
        expect(refused).toBeInstanceOf(ConflictException);
        expect(refused).toMatchObject({ response: { code: 'SYNC_ALREADY_RUNNING', message: 'ICOUNT_SYNC_ALREADY_RUNNING' } });
        expect(read).toHaveBeenCalledTimes(1);
      } finally { clock.mockRestore(); }
    } finally { release(); await Promise.allSettled([first, ...(second ? [second] : [])]); }
    expect((await first)[0]).toMatchObject({ receiptPersisted: true });
  });

  it('recovers after restart despite a stale crashed running row without rewriting its old counts', async () => {
    const old = await db.externalSyncLog.create({ data: { tenantId: tenants[0]!, provider: 'icount', entityType: 'documents',
      status: 'running', recordsCreated: 7, startedAt: new Date(Date.now() - 2 * 60 * 60_000) } });
    expect((await service(jest.fn().mockResolvedValue({ status: true, docs: [] })).runSync(tenants[0]!, ['documents']))[0]).toMatchObject({ receiptPersisted: true });
    expect(await db.externalSyncLog.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: 'running', recordsCreated: 7 });
  });

  it('leaves an existing CRM row entirely unchanged on failed detail and rereads durable partial counts', async () => {
    const before = await db.crmCompany.create({ data: { tenantId: tenants[0]!, legalName: 'Synthetic existing customer', displayName: 'Synthetic existing customer',
      city: 'Haifa', countryCode: 'IL', externalSource: 'icount', externalId: '77', roles: { create: { roleType: 'customer' } } } satisfies Prisma.CrmCompanyCreateInput });
    const touchLastSync = jest.fn();
    const sync = new SyncService(db, { authenticate: jest.fn().mockResolvedValue({ apiToken: 'synthetic-token' }),
      getClients: jest.fn().mockResolvedValue({ status: true, clients: [{ client_id: '77', client_name: 'Short list only' }] }),
      getClientById: jest.fn().mockRejectedValue(new Error('PRIVATE PROVIDER FAILURE')) } as never,
    { getCredentials: jest.fn().mockResolvedValue({ apiToken: 'synthetic-token' }), touchLastSync } as never, { reloadFromPrisma: jest.fn() } as never);
    expect((await sync.runSync(tenants[0]!, ['clients']))[0]).toMatchObject({ recordsFailed: 1, recordsUpdated: 0, receiptPersisted: true });
    expect(await db.crmCompany.findUniqueOrThrow({ where: { id: before.id } })).toEqual(before);
    const history = await service(jest.fn()).getLogs(tenants[0]!);
    expect(history.find((row) => row.entityType === 'clients')).toMatchObject({ status: 'partial', recordsFailed: 1, errorNote: 'ICOUNT_CLIENT_DETAIL_INCOMPLETE' });
    expect(JSON.stringify(history)).not.toContain('PRIVATE PROVIDER FAILURE');
    expect(touchLastSync).not.toHaveBeenCalled();
  });

  it('stores the same provider identity independently per tenant and refreshes one without replacing either identity', async () => {
    const number = Math.floor(Date.now() / 1000);
    const read = jest.fn().mockResolvedValue({ status: true, docs: [document(number)] });
    expect((await service(read).runSync(tenants[0]!, ['documents']))[0].recordsCreated).toBe(1);
    expect((await service(read).runSync(tenants[1]!, ['documents']))[0].recordsCreated).toBe(1);
    const before = await db.fiscalDocument.findMany({ where: { tenantId: { in: tenants }, externalId: `invoice:${number}` }, orderBy: { tenantId: 'asc' } });
    expect(before).toHaveLength(2);
    expect((await service(read).runSync(tenants[0]!, ['documents']))[0]).toMatchObject({ recordsCreated: 0, recordsUpdated: 1 });
    const after = await db.fiscalDocument.findMany({ where: { tenantId: { in: tenants }, externalId: `invoice:${number}` }, orderBy: { tenantId: 'asc' } });
    expect(after.map((row) => row.id)).toEqual(before.map((row) => row.id));
    expect(after.find((row) => row.tenantId === tenants[1])?.updatedAt).toEqual(before.find((row) => row.tenantId === tenants[1])?.updatedAt);
    expect(await db.finBalanceEntry.count({ where: { tenantId: { in: tenants } } })).toBe(0);
    expect(await db.finBalanceEvent.count({ where: { tenantId: { in: tenants } } })).toBe(0);
  });

  it('does not swallow unrelated P2002 as a skipped document and safely retries committed earlier effects', async () => {
    const number = Math.floor(Date.now() / 1000) + 20;
    const read = jest.fn().mockResolvedValue({ status: true, docs: [document(number), document(number + 1), document(number + 2)] });
    const faulted = new Proxy(db, { get(target, property) {
      if (property === '$transaction') return (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => target.$transaction((tx) => operation(new Proxy(tx, { get(transaction, member) {
        if (member === 'fiscalDocument') return new Proxy(transaction.fiscalDocument, { get(model, method) {
          if (method === 'create') return async (args: Prisma.FiscalDocumentCreateArgs) => {
            if (args.data.docNo === String(number + 1)) throw new Prisma.PrismaClientKnownRequestError('Synthetic unrelated unique failure', { code: 'P2002', clientVersion: 'fixture', meta: { target: ['unrelatedFinancialIdentity'] } });
            return model.create(args);
          };
          return Reflect.get(model, method, model);
        } });
        return Reflect.get(transaction, member, transaction);
      } })));
      const value = Reflect.get(target, property, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    expect((await service(read, faulted).runSync(tenants[0]!, ['documents']))[0]).toMatchObject({ recordsTotal: 3, recordsCreated: 1, recordsSkipped: 0, errorNote: 'ICOUNT_SYNC_FAILED', report: { outcome: 'incomplete' } });
    expect((await service(read).runSync(tenants[0]!, ['documents']))[0]).toMatchObject({ recordsCreated: 2, recordsUpdated: 1 });
  });

  it('executes the actual migration script through installed Prisma and preserves the old key on index replacement failure', async () => {
    const schema = `icount166_${randomUUID().replaceAll('-', '')}`;
    const migration = readFileSync(resolve(__dirname, '../../../prisma/migrations/20261105120000_fiscal_document_tenant_unique/migration.sql'), 'utf8');
    await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    try {
      await db.$executeRawUnsafe(`CREATE TABLE "${schema}".fiscal_documents ("tenantId" text NOT NULL, provider text NOT NULL, "externalId" text NOT NULL)`);
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX "fiscal_documents_provider_externalId_key" ON "${schema}".fiscal_documents(provider,"externalId")`);
      await db.$executeRawUnsafe(`CREATE INDEX "fiscal_documents_tenantId_provider_externalId_key" ON "${schema}".fiscal_documents("externalId")`);
      const result = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'execute', '--stdin', '--schema', 'prisma/schema.prisma'], {
        cwd: resolve(__dirname, '../../..'), input: `SET search_path TO "${schema}";\n${migration}`,
        env: { ...process.env, DATABASE_URL: testPostgresUrl }, encoding: 'utf8', timeout: 30_000,
      });
      expect(result.error).toBeUndefined(); expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('already exists');
      expect(result.stderr).toContain('fiscal_documents_tenantId_provider_externalId_key');
      const old = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM pg_indexes WHERE schemaname=${schema} AND indexname='fiscal_documents_provider_externalId_key'`;
      expect(old[0]?.count).toBe(1n);
      await db.$executeRawUnsafe(`INSERT INTO "${schema}".fiscal_documents VALUES ('one','icount','same')`);
      await expect(db.$executeRawUnsafe(`INSERT INTO "${schema}".fiscal_documents VALUES ('two','icount','same')`)).rejects.toThrow();
    } finally { await db.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`); }
  });
});
