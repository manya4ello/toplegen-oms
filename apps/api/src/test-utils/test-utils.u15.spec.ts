import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import { TestUtilsController } from './test-utils.controller';
import { TestUtilsService } from './test-utils.service';

type Row = Record<string, unknown>;

/** Records every `create({ data })` per Prisma model inside the fixture transaction. */
function fixtureHarness(loginToken: (login: string) => string = () => 'token') {
  const records: Record<string, Row[]> = {};
  const models: Record<string, unknown> = {};
  const tx = new Proxy(models, {
    get(target, model: string) {
      target[model] ??= {
        create: jest.fn(({ data }: { data: Row }) => {
          (records[model] ??= []).push(data);
          return Promise.resolve(data);
        }),
      };
      return target[model];
    },
  });
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  const auth = {
    reloadFromDb: jest.fn().mockResolvedValue(undefined),
    login: jest.fn(({ login }: { login: string }) =>
      Promise.resolve({ token: loginToken(login) }),
    ),
  };
  const service = new TestUtilsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    auth as never,
  );
  return { records, prisma, auth, service };
}

function serviceWithoutDatabase(connectionEnabled: boolean, prisma: Row = {}) {
  return new TestUtilsService(
    { connectionEnabled, $transaction: jest.fn(), ...prisma } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('Commercial and VAT fixture routes are locked to the Playwright harness', () => {
  const originalEnv = { ...process.env };
  const service = {
    setupU15Commercial: jest.fn().mockResolvedValue({ tenantId: 'u15' }),
    setupQuotationVat: jest.fn().mockResolvedValue({ tenantId: 'vat' }),
    inspectQuotationVat: jest.fn().mockResolvedValue({ remaining: {} }),
  };
  const controller = new TestUtilsController(service as never);
  const routes: Array<[string, (secret?: string) => Promise<unknown>]> = [
    ['commercial setup', (secret) => controller.setupU15Commercial(secret)],
    ['VAT setup', (secret) => controller.setupQuotationVat(secret)],
    [
      'VAT inspection',
      (secret) => controller.inspectQuotationVat(secret, { tenantId: 'vat' }),
    ],
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'test';
    process.env.PLAYWRIGHT_E2E = 'true';
    process.env.U15_DB_FIXTURES = 'true';
    process.env.TEST_CLEANUP_SECRET = 'secret';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it.each([
    ['missing secret', undefined, 'test', 'true', 'true'],
    ['wrong secret', 'wrong', 'test', 'true', 'true'],
    ['non-test environment', 'secret', 'production', 'true', 'true'],
    ['non-Playwright process', 'secret', 'test', 'false', 'true'],
    ['fixture flag disabled', 'secret', 'test', 'true', 'false'],
  ])('denies %s on every route', async (_label, secret, env, pw, flag) => {
    process.env.NODE_ENV = env;
    process.env.PLAYWRIGHT_E2E = pw;
    process.env.U15_DB_FIXTURES = flag;

    for (const [, call] of routes) {
      await expect(call(secret)).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(service.setupU15Commercial).not.toHaveBeenCalled();
    expect(service.setupQuotationVat).not.toHaveBeenCalled();
    expect(service.inspectQuotationVat).not.toHaveBeenCalled();
  });

  it.each(routes)('serves %s when every lock passes', async (_name, call) => {
    await expect(call('secret')).resolves.toBeDefined();
  });
});

describe('U15 commercial fixture', () => {
  const originalEnv = { ...process.env };
  const tokens = (login: string) =>
    login.includes('u15-sales-')
      ? 'sales-token'
      : login.includes('u15-approver-')
        ? 'approver-token'
        : 'viewer-token';

  beforeEach(() => {
    process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID = 'fixture';
    process.env.EMAIL_CREDENTIAL_KEYS_JSON = JSON.stringify({ fixture: Buffer.alloc(32, 7).toString('base64') });
    process.env.U15_SMTP_HOST = '127.0.0.1';
    process.env.U15_SMTP_PORT = '2526';
    process.env.U15_SMTP_USER = 'smtp-user';
    process.env.U15_SMTP_PASSWORD = 'smtp-password';
    process.env.U15_SMTP_FROM_EMAIL = 'sales@example.test';
    process.env.U15_SMTP_FROM_NAME = 'U15 Sales';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('separates roles: only the sales manager manages quotations, only the approver approves, the viewer only reads', async () => {
    const { records, auth, service } = fixtureHarness(tokens);

    const fixture = await service.setupU15Commercial();

    const permissionsOf = (code: string) =>
      records.authRole.find((role) => role.code === code)
        ?.permissionsJson as string[];
    const sales = permissionsOf(fixture.salesManagerRoleCode);
    const approver = permissionsOf(fixture.approverRoleCode);
    const viewer = permissionsOf(fixture.viewerRoleCode);
    expect(sales).toEqual(
      expect.arrayContaining(['quotation.manage', 'email.send']),
    );
    expect(sales).not.toContain('quotation.approve');
    expect(approver).toContain('quotation.approve');
    expect(approver).not.toContain('quotation.manage');
    expect(viewer).toEqual([
      'dashboard.read',
      'companies.read',
      'quotation.read',
    ]);
    for (const [login, role, permissions] of [
      ['u15-sales-', fixture.salesManagerRoleCode, sales],
      ['u15-approver-', fixture.approverRoleCode, approver],
      ['u15-viewer-', fixture.viewerRoleCode, viewer],
    ] as const) {
      expect(
        records.authUser.find((user) => String(user.login).includes(login)),
      ).toMatchObject({ rolesJson: [role], permissionsJson: permissions });
    }
    expect(fixture).toMatchObject({
      salesManagerToken: 'sales-token',
      approverToken: 'approver-token',
      viewerToken: 'viewer-token',
    });
    expect(auth.login).toHaveBeenCalledTimes(3);
  });

  it('seeds a thin-margin EUR quotation that needs approval, with a snapshot hash matching its stored revision', async () => {
    const { records, service } = fixtureHarness();

    const fixture = await service.setupU15Commercial();

    const quotation = records.salesQuotation[0];
    const revision = (quotation.revisionsJson as Row[])[0];
    const line = (revision.lines as Row[])[0];
    expect(fixture.expected).toMatchObject({
      quantity: 3,
      costPrice: 'EUR 600.00',
      unitPrice: 'EUR 630.00',
      lineTotal: 'EUR 1890.00',
      marginPct: 4.76,
      approvalRequired: true,
      approvalState: 'required',
    });
    expect(quotation).toMatchObject({
      tenantId: fixture.tenantId,
      currencyCode: 'EUR',
      approvalRequired: true,
      approvalState: 'required',
      totalAmount: 'EUR 1890.00',
    });
    expect(revision).toMatchObject({
      currencyCode: 'EUR',
      exchangeRateAtQuote: '4.000000',
    });
    expect(line).toMatchObject({
      productId: fixture.productId,
      pricingBasisSource: 'catalog_product',
      marginBand: 'thin',
      marginPct: 4.76,
      floorBreached: true,
    });
    expect(revision.layoutRows).toEqual([{ type: 'product', lineId: line.id }]);
    expect(records.catalogProduct[0]).toMatchObject({
      costPrice: 600,
      costCurrencyCode: 'EUR',
    });
    expect(records.pricingRule[0]).toMatchObject({
      scopeType: 'client',
      scopeValue: fixture.customerCompanyId,
      ruleType: 'markup_pct',
      ruleValue: 5,
    });
    expect(fixture.revisionSnapshotHash).toBe(
      quotationRevisionSnapshotHash(revision as never),
    );
  });

  it('configures a loopback sender for the sales manager without leaking its password', async () => {
    const { records, service } = fixtureHarness();

    const fixture = await service.setupU15Commercial();

    expect(records.smtpImapConnection).toBeUndefined();
    expect(records.emailConnector).toEqual([expect.objectContaining({
      tenantId: fixture.tenantId, personalOwnerUserId: fixture.salesManagerUserId,
    })]);
    expect(records.emailSmtpImapProfile).toEqual([expect.objectContaining({
      smtpHost: '127.0.0.1', smtpPort: 2526, fromEmail: 'sales@example.test',
    })]);
    expect(records.emailConnectorCredential).toEqual([expect.objectContaining({
      credentialType: 'SMTP_IMAP_PASSWORDS', keyId: 'fixture',
    })]);
    expect(JSON.stringify(records.emailConnectorCredential)).not.toContain('smtp-password');
    expect(fixture).toMatchObject({
      smtpConfigured: true,
      senderEmail: 'sales@example.test',
    });
    expect(JSON.stringify(fixture)).not.toContain('smtp-password');
  });

  it.each([
    [
      'no SMTP variables are set',
      () => {
        for (const name of Object.keys(process.env)) {
          if (name.startsWith('U15_SMTP_')) delete process.env[name];
        }
      },
      undefined,
    ],
    [
      'SMTP is switched off by the caller',
      () => undefined,
      { includeSmtp: false },
    ],
  ])('creates no sender when %s', async (_label, arrange, options) => {
    arrange();
    const { records, service } = fixtureHarness();

    const fixture = await service.setupU15Commercial(options);

    expect(records.smtpImapConnection).toBeUndefined();
    expect(fixture).toMatchObject({
      smtpConfigured: false,
      senderEmail: null,
      smtpIdentityId: null,
    });
  });

  it.each([
    ['localhost', 'localhost'],
    ['IPv6 loopback', '[::1]'],
  ])('accepts the %s host', async (_label, host) => {
    process.env.U15_SMTP_HOST = host;
    const { service } = fixtureHarness();

    await expect(service.setupU15Commercial()).resolves.toMatchObject({
      smtpConfigured: true,
    });
  });

  it.each([
    ['a missing variable', { U15_SMTP_PASSWORD: '' }],
    ['a non-loopback host', { U15_SMTP_HOST: 'smtp.example.com' }],
    ['a port of zero', { U15_SMTP_PORT: '0' }],
    ['a port above 65535', { U15_SMTP_PORT: '65536' }],
    ['a non-numeric port', { U15_SMTP_PORT: 'abc' }],
    ['an invalid sender address', { U15_SMTP_FROM_EMAIL: 'not-an-address' }],
  ])('rejects %s before creating any tenant data', async (_label, override) => {
    Object.assign(process.env, override);
    const { prisma, service } = fixtureHarness();

    await expect(service.setupU15Commercial()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('generates new identifiers on every run', async () => {
    const { service } = fixtureHarness();

    const first = await service.setupU15Commercial();
    const second = await service.setupU15Commercial();

    for (const key of [
      'tenantId',
      'quotationId',
      'revisionId',
      'productId',
      'customerCompanyId',
      'pricingRuleId',
      'salesManagerRoleCode',
      'approverRoleCode',
      'viewerRoleCode',
    ] as const) {
      expect(second[key]).not.toBe(first[key]);
    }
  });

  it('requires a database connection', async () => {
    await expect(
      serviceWithoutDatabase(false).setupU15Commercial(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('reports both errors when the cleanup after a failed login also fails', async () => {
    const { auth, service } = fixtureHarness();
    auth.login.mockRejectedValue(new Error('sales login failed'));
    jest
      .spyOn(service, 'teardown')
      .mockRejectedValue(new Error('cleanup failed'));

    await expect(service.setupU15Commercial()).rejects.toMatchObject({
      errors: [
        expect.objectContaining({ message: 'sales login failed' }),
        expect.objectContaining({ message: 'cleanup failed' }),
      ],
    });
  });

  it('removes the committed tenant when a login fails, but only after every login settled', async () => {
    const { auth, records, service } = fixtureHarness();
    const logins = new Map<string, (value: unknown, fail?: boolean) => void>();
    auth.login.mockImplementation(
      ({ login }: { login: string }) =>
        new Promise((resolve, reject) => {
          logins.set(
            login.split('@')[0].replace(/-.{8}$/, ''),
            (value, fail) => (fail ? reject(value) : resolve(value)),
          );
        }),
    );
    const teardown = jest
      .spyOn(service, 'teardown')
      .mockResolvedValue(undefined);
    const outcome = service.setupU15Commercial().then(
      () => null,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect([...logins.keys()].sort()).toEqual([
      'u15-approver',
      'u15-sales',
      'u15-viewer',
    ]);

    const failure = new Error('sales login failed');
    logins.get('u15-sales')!(failure, true);
    logins.get('u15-approver')!({ token: 'a' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(teardown).not.toHaveBeenCalled();

    logins.get('u15-viewer')!({ token: 'v' });
    await expect(outcome).resolves.toBe(failure);
    expect(teardown).toHaveBeenCalledWith(records.tenant[0].id);
  });
});

describe('VAT fixture', () => {
  const tokens = (login: string) =>
    login.includes('-manager-') ? 'manager-token' : 'viewer-token';

  it('builds the VAT graph without SMTP or delivery and binds each portal snapshot to its company', async () => {
    const { records, auth, service } = fixtureHarness(tokens);

    const fixture = await service.setupQuotationVat();

    expect(fixture).toMatchObject({
      managerToken: 'manager-token',
      viewerToken: 'viewer-token',
    });
    expect(records.tenant).toEqual([
      expect.objectContaining({
        id: fixture.tenantId,
        isTestTenant: true,
        slug: `feat141-vat-${fixture.tenantId}`,
      }),
    ]);
    const [manager, viewer] = records.authRole.map(
      (role) => role.permissionsJson as string[],
    );
    expect(manager).toContain('quotation.manage');
    expect(viewer).not.toContain('quotation.manage');
    expect(
      [...manager, ...viewer].some(
        (permission) =>
          permission.startsWith('settings.') || permission === 'email.send',
      ),
    ).toBe(false);
    expect(records.vatRule).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: fixture.customerRuleId,
          rate: 0.05,
          isActive: true,
        }),
        expect.objectContaining({
          id: fixture.countryRuleId,
          rate: 0.18,
          isDefault: true,
        }),
        expect.objectContaining({
          id: fixture.inactiveRuleId,
          isActive: false,
        }),
      ]),
    );

    const draft = records.salesQuotation.find(
      (row) => row.id === fixture.draft.quotationId,
    )!;
    const revisions = draft.revisionsJson as Row[];
    expect(revisions.map((revision) => revision.status)).toEqual([
      'sent',
      'draft',
    ]);
    expect(revisions[1].vat).toBeUndefined();
    expect(quotationRevisionSnapshotHash(revisions[0] as never)).toBe(
      fixture.draft.historicalSnapshotHash,
    );

    expect(records.salesQuotation).toHaveLength(4);
    for (const entry of fixture.surfaces) {
      const portal = records.portalUser.find(
        (row) => row.email === entry.portalEmail,
      )!;
      expect(portal.tenants).toMatchObject({
        create: {
          tenantId: fixture.tenantId,
          companyId: entry.companyId,
          status: 'active',
          canPlaceOrders: false,
        },
      });
      const quotation = records.salesQuotation.find(
        (row) => row.id === entry.quotationId,
      )!;
      expect(quotation).toMatchObject({
        status: 'sent',
        deliveryState: 'legacy_unverified',
        requesterCompanyId: entry.companyId,
      });
      const revision = (quotation.revisionsJson as Row[])[0];
      expect(revision.vat).toMatchObject({
        basis: entry.kind,
        ratePct: entry.kind === 'domestic' ? 18 : 0,
      });
      expect(quotationRevisionSnapshotHash(revision as never)).toBe(
        entry.revisionSnapshotHash,
      );
    }
    expect(records.smtpImapConnection).toBeUndefined();
    expect(records.salesQuotationDelivery).toBeUndefined();
    expect(auth.login).toHaveBeenCalledTimes(2);
  });

  it('generates new identifiers on every run', async () => {
    const { service } = fixtureHarness();

    const first = await service.setupQuotationVat();
    const second = await service.setupQuotationVat();

    expect(second.tenantId).not.toBe(first.tenantId);
    expect(second.draft.quotationId).not.toBe(first.draft.quotationId);
    expect(second.surfaces[0].companyId).not.toBe(first.surfaces[0].companyId);
  });

  it('removes the committed tenant when a login fails', async () => {
    const { service, auth, records } = fixtureHarness();
    auth.login.mockRejectedValueOnce(new Error('VAT login failed'));
    const teardown = jest
      .spyOn(service, 'teardown')
      .mockResolvedValue(undefined);

    await expect(service.setupQuotationVat()).rejects.toThrow(
      'VAT login failed',
    );
    expect(teardown).toHaveBeenCalledWith(records.tenant[0].id);
  });

  it('reports both errors when the cleanup after a failed setup also fails', async () => {
    const { service, auth } = fixtureHarness();
    auth.login.mockRejectedValueOnce(new Error('VAT login failed'));
    jest
      .spyOn(service, 'teardown')
      .mockRejectedValue(new Error('cleanup failed'));

    await expect(service.setupQuotationVat()).rejects.toMatchObject({
      errors: [
        expect.objectContaining({ message: 'VAT login failed' }),
        expect.objectContaining({ message: 'cleanup failed' }),
      ],
    });
  });

  it('requires a database connection to set up or inspect', async () => {
    const service = serviceWithoutDatabase(false);

    await expect(service.setupQuotationVat()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(service.inspectQuotationVat('any')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  describe('inspection', () => {
    const tenantId = '11111111-1111-1111-1111-111111111111';

    it.each([
      [{ isTestTenant: false, slug: `feat141-vat-${tenantId}` }],
      [{ isTestTenant: true, slug: 'another-test' }],
    ])('refuses a tenant outside the owned VAT graph: %j', async (tenant) => {
      const findMany = jest.fn();
      const service = serviceWithoutDatabase(true, {
        tenant: { findUnique: jest.fn().mockResolvedValue(tenant) },
        salesQuotation: { findMany },
      });

      await expect(
        service.inspectQuotationVat(tenantId),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findMany).not.toHaveBeenCalled();
    });

    it('refuses an id that is not a UUID before querying anything', async () => {
      const findUnique = jest.fn();
      const service = serviceWithoutDatabase(true, { tenant: { findUnique } });

      await expect(
        service.inspectQuotationVat('../../tenant'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(findUnique).not.toHaveBeenCalled();
    });
  });
});

describe('Test tenant teardown order', () => {
  // Each pair is a foreign-key constraint: the first table must be emptied
  // before the second one (or before the tenant row) may be deleted.
  const MUST_PRECEDE: Array<[string, string]> = [
    ['salesQuotation.updateMany', 'salesQuotationDeliveryOperation.deleteMany'],
    [
      'salesQuotationDeliveryOperation.deleteMany',
      'salesQuotationDeliveryAttempt.deleteMany',
    ],
    [
      'salesQuotationDeliveryAttempt.deleteMany',
      'salesQuotationDelivery.deleteMany',
    ],
    ['salesQuotationDelivery.deleteMany', 'docGeneratedDocument.deleteMany'],
    ['docGeneratedDocument.deleteMany', 'salesQuotation.deleteMany'],
    ['finBalanceDiscrepancy.deleteMany', 'finBalanceEvent.deleteMany'],
    ['finBalanceEvent.deleteMany', 'finBalanceOperation.deleteMany'],
    ['finBalanceOperation.deleteMany', 'finBalanceEntry.deleteMany'],
    ['finMarginSnapshot.deleteMany', 'salesOrder.deleteMany'],
    ['authRole.deleteMany', 'tenant.delete'],
    ['emailSecurityState.deleteMany', 'tenant.delete'],
  ];

  it('removes children before parents so no foreign key blocks the tenant delete', async () => {
    const done = new Set<string>();
    const emailSecurityFilters: unknown[] = [];
    const step = (call: string, args?: unknown) => {
      for (const [first, second] of MUST_PRECEDE) {
        if (call === second && !done.has(first)) {
          throw new Error(`foreign key: ${second} ran before ${first}`);
        }
      }
      done.add(call);
      if (call === 'emailSecurityState.deleteMany') {
        emailSecurityFilters.push(args);
      }
      return Promise.resolve({ count: 0 });
    };
    const tx = new Proxy<Record<string, unknown>>(
      {},
      {
        get: (_target, model: string) => ({
          deleteMany: (args: unknown) => step(`${model}.deleteMany`, args),
          updateMany: (args: unknown) => step(`${model}.updateMany`, args),
          delete: (args: unknown) => step(`${model}.delete`, args),
        }),
      },
    );
    const prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ isTestTenant: true }),
      },
      portalUserTenant: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    };
    const service = new TestUtilsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { reloadFromDb: jest.fn() } as never,
    );

    await expect(service.teardown('tenant-x')).resolves.toBeUndefined();

    expect(done.has('tenant.delete')).toBe(true);
    for (const call of MUST_PRECEDE.flat()) expect(done.has(call)).toBe(true);
    expect(emailSecurityFilters).toEqual([{ where: { tenantId: 'tenant-x' } }]);
  });
});
