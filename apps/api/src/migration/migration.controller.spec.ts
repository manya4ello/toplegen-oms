import {
  BadRequestException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as ExcelJS from 'exceljs';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { signToken } from '../auth/auth.token';
import type { AuthUser } from '../auth/auth.types';
import { cloneDefaultAuthRoles } from '../auth/auth.seed';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { RequestContextMiddleware } from '../common/request-context.middleware';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { TenantGuard } from '../common/tenant.guard';
import { PrismaService } from '../database/prisma.service';
import { MigrationController } from './migration.controller';
import { MigrationService } from './migration.service';
import {
  admitMigrationFile,
  admitMigrationMetadata,
  parseMigrationMappingJson,
} from './migration-import.admission';

const TENANT = '10000000-0000-4000-8000-000000000001';
const FOREIGN = '10000000-0000-4000-8000-000000000002';
const SECRET = 'synthetic-migration-admission-session-secret32';
const actor: AuthUser = {
  id: 'migration-admin',
  tenantId: TENANT,
  login: 'migration-admin',
  displayName: 'Migration fixture',
  roles: ['migration_admin'],
  permissions: ['settings.manage'],
};
const denied: AuthUser = {
  ...actor,
  id: 'migration-denied',
  login: 'migration-denied',
  roles: ['migration_denied'],
  permissions: ['companies.read'],
};
const routes = [
  {
    route: 'companies',
    method: 'importCompanies',
    required: 'legalName',
    mapping: { legalName: 'A', role: 'B', taxId: null },
    values: ['Компания שלום', 'customer'],
  },
  {
    route: 'products',
    method: 'importProducts',
    required: 'defaultName',
    mapping: { defaultName: 'A', baseUomCode: 'B', internalCode: null },
    values: ['Подшипник שלום', 'pcs'],
  },
  {
    route: 'balances',
    method: 'importBalances',
    required: 'companyName',
    mapping: {
      companyName: 'A',
      kind: 'B',
      referenceNo: 'C',
      currencyCode: 'D',
      amount: 'E',
      dueDate: 'F',
      notes: null,
    },
    values: ['Acme Ltd', 'receivable', 'OPEN-1', 'ILS', '125.50', '2026-10-05'],
  },
] as const;
type Route = (typeof routes)[number];
type ColumnMap = Record<string, string | null>;
async function workbook(values: readonly unknown[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Import').addRow([...values]);
  return Buffer.from(await book.xlsx.writeBuffer());
}
function file(
  buffer: Buffer,
  originalname = 'import.xlsx',
  mimetype = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
): Express.Multer.File {
  return {
    buffer,
    size: buffer.length,
    originalname,
    mimetype,
  } as Express.Multer.File;
}

const REQUIRED_COLUMNS = {
  companies: ['legalName', 'role'],
  products: ['defaultName', 'baseUomCode'],
  balances: ['companyName', 'kind', 'amount', 'dueDate'],
} as const;

describe('migration upload admission', () => {
  let buffer: Buffer;
  beforeAll(async () => {
    buffer = await workbook(['Small fixture', 'customer']);
  });

  describe('column mapping', () => {
    const admit = (route: Route, mapping: unknown) =>
      parseMigrationMappingJson(route.route, JSON.stringify(mapping));

    it.each(routes)(
      'accepts the complete $route mapping unchanged',
      (route) => {
        expect(admit(route, route.mapping)).toEqual(route.mapping);
      },
    );

    it.each([
      ['missing JSON', undefined],
      ['malformed JSON', '{'],
      ['an object instead of text', {}],
      ['null', 'null'],
      ['an array', '[]'],
      ['a scalar', '42'],
      ['an empty object', '{}'],
    ])('refuses %s as the mapping', (_name, json) => {
      for (const route of routes) {
        expect(() => parseMigrationMappingJson(route.route, json)).toThrow(
          BadRequestException,
        );
      }
    });

    it('refuses a mapping text longer than 8192 characters', () => {
      const padded = JSON.stringify(routes[0].mapping) + ' '.repeat(8_200);
      expect(() => parseMigrationMappingJson('companies', padded)).toThrow(
        BadRequestException,
      );
    });

    it.each(
      routes.flatMap((route) =>
        Object.keys(route.mapping).map(
          (field) => [route.route, field] as const,
        ),
      ),
    )(
      '%s: %s is refused when unmapped only if the import cannot run without it',
      (routeName, field) => {
        const route = routes.find(
          (candidate) => candidate.route === routeName,
        )!;
        const mapping = { ...route.mapping, [field]: null };
        const required = (
          REQUIRED_COLUMNS[route.route] as readonly string[]
        ).includes(field);

        if (required)
          expect(() => admit(route, mapping)).toThrow(BadRequestException);
        else expect(() => admit(route, mapping)).not.toThrow();
      },
    );

    it.each([
      ['an object', {}],
      ['a number', 1],
      ['a boolean', true],
      ['zero', '0'],
      ['a fraction', '1.5'],
      ['a number past 16384', '16385'],
      ['a letter column past XFD', 'XFE'],
      ['a malformed letter column', 'A0'],
      ['null', null],
      ['blank', '  '],
    ])('refuses %s as a required column', (_name, column) => {
      for (const route of routes) {
        expect(() =>
          admit(route, { ...route.mapping, [route.required]: column }),
        ).toThrow(BadRequestException);
      }
    });

    it.each(['A', 'a', ' b ', '1', ' 16384 ', 'XFD', 'xfd', 'AAA'])(
      'accepts the column %j',
      (column) => {
        for (const route of routes) {
          expect(() =>
            admit(route, { ...route.mapping, [route.required]: column }),
          ).not.toThrow();
        }
      },
    );

    it('treats a blank optional column as unmapped but refuses a bad optional one', () => {
      expect(() =>
        admit(routes[0], { ...routes[0].mapping, taxId: ' ' }),
      ).not.toThrow();
      expect(() =>
        admit(routes[0], { ...routes[0].mapping, taxId: 'XFE' }),
      ).toThrow(BadRequestException);
      expect(() =>
        admit(routes[0], { ...routes[0].mapping, taxId: 5 }),
      ).toThrow(BadRequestException);
    });

    it.each([
      ['an unknown key', 'injectedField'],
      ['a key of another import', 'companyName'],
    ])('refuses %s in a companies mapping', (_name, key) => {
      expect(() =>
        admit(routes[0], { ...routes[0].mapping, [key]: 'C' }),
      ).toThrow(BadRequestException);
    });
  });

  describe('uploaded file', () => {
    it('requires a file', () => {
      expect(() => admitMigrationMetadata(undefined)).toThrow(
        BadRequestException,
      );
    });

    it.each([
      [
        'a renamed extension',
        'import.exe',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      ['a legacy .xls', 'import.xls', 'application/vnd.ms-excel'],
      ['a mismatched MIME type', 'import.xlsx', 'application/pdf'],
    ])('refuses %s', (_name, originalname, mimetype) => {
      expect(() =>
        admitMigrationMetadata(file(buffer, originalname, mimetype)),
      ).toThrow(BadRequestException);
    });

    it.each([
      '',
      'application/octet-stream',
      'application/zip',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ])('accepts an .XLSX name with the browser MIME type %j', (mimetype) => {
      expect(() =>
        admitMigrationMetadata(file(buffer, 'Импорт שלום.XLSX', mimetype)),
      ).not.toThrow();
    });

    it('refuses bytes that are not a workbook even when named .xlsx', async () => {
      await expect(
        admitMigrationFile(Buffer.from('%PDF-1.7\nsmall renamed fixture')),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('admits a real small workbook', async () => {
      await expect(admitMigrationFile(buffer)).resolves.toBeUndefined();
    });
  });

  describe('every import route admits before it calls the service', () => {
    function fixture() {
      const service = {
        importCompanies: jest.fn().mockResolvedValue({ imported: 1 }),
        importProducts: jest.fn().mockResolvedValue({ imported: 1 }),
        importBalances: jest.fn().mockResolvedValue({ imported: 1 }),
      };
      return {
        service,
        controller: new MigrationController(
          service as unknown as MigrationService,
        ),
      };
    }
    const call = (
      controller: MigrationController,
      route: Route,
      inputFile: Express.Multer.File | undefined,
      json: unknown,
    ) =>
      Promise.resolve().then(() =>
        controller[route.method](
          inputFile as Express.Multer.File,
          json as string,
          actor,
        ),
      );

    it.each(routes)(
      '$route: refuses a bad mapping, a missing file, a legacy file and non-workbook bytes',
      async (route) => {
        const { controller, service } = fixture();
        const good = JSON.stringify(route.mapping);
        await expect(
          call(controller, route, file(buffer), '{'),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          call(controller, route, undefined, good),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          call(controller, route, file(Buffer.from('%PDF-1.7\nx')), good),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          call(
            controller,
            route,
            file(buffer, 'import.xls', 'application/vnd.ms-excel'),
            good,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(service[route.method]).not.toHaveBeenCalled();
      },
    );

    it.each(routes)(
      '$route: hands the original bytes, the mapping and the actor to the service',
      async (route) => {
        const { controller, service } = fixture();
        const mapping: ColumnMap = {
          ...route.mapping,
          [route.required]: ' 1 ',
        };

        await expect(
          call(controller, route, file(buffer), JSON.stringify(mapping)),
        ).resolves.toEqual({ imported: 1 });

        expect(service[route.method]).toHaveBeenCalledWith(
          buffer,
          mapping,
          actor,
        );
        expect(service[route.method].mock.calls[0][0]).toBe(buffer);
      },
    );
  });
});

describe('migration import over HTTP', () => {
  let app: INestApplication;
  let buffers: Map<string, Buffer>;
  const previousSecret = process.env.AUTH_SESSION_SECRET;
  const creates = {
    companies: jest.fn(),
    products: jest.fn(),
    balances: jest.fn(),
    events: jest.fn(),
    roles: jest.fn(),
  };
  let service: MigrationService;
  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET = SECRET;
    buffers = new Map(
      await Promise.all(
        routes.map(
          async (route) => [route.route, await workbook(route.values)] as const,
        ),
      ),
    );
    const profile = new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: 'single_company',
      SINGLE_COMPANY_TENANT_NAME: 'Migration fixture',
      SINGLE_COMPANY_TENANT_SLUG: 'migration-fixture',
    });
    profile.selectTenant(TENANT);
    const context = new TenantContextService(profile);
    const users = [actor, denied].map((user) => ({
      ...user,
      rolesJson: user.roles,
      permissionsJson: [],
      isActive: true,
      authorizationEpoch: 0,
      principalType: 'human',
      passwordHash: 'unused',
    }));
    const roles = [
      ...cloneDefaultAuthRoles(),
      {
        code: 'migration_admin',
        displayName: 'Migration admin',
        description: '',
        permissions: actor.permissions,
        isSystem: false,
      },
      {
        code: 'migration_denied',
        displayName: 'Migration denied',
        description: '',
        permissions: denied.permissions,
        isSystem: false,
      },
    ].map((role) => ({
      ...role,
      tenantId: TENANT,
      permissionsJson: role.permissions,
    }));
    const tx = {
      finBalanceEntry: { create: creates.balances },
      finBalanceEvent: { create: creates.events },
    };
    const prisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(false),
      authUser: {
        findUnique: jest.fn(
          async ({ where }: { where: { id: string } }) =>
            users.find((user) => user.id === where.id) ?? null,
        ),
        findMany: jest.fn().mockResolvedValue(users),
      },
      authRole: { findMany: jest.fn().mockResolvedValue(roles) },
      crmCompany: {
        findFirst: jest.fn(
          async ({
            where,
          }: {
            where: { tenantId: string; legalName?: unknown };
          }) =>
            where.tenantId === TENANT && typeof where.legalName === 'object'
              ? { id: 'company-1', legalName: 'Acme Ltd' }
              : null,
        ),
        create: creates.companies,
      },
      crmCompanyRole: { upsert: creates.roles },
      catalogProduct: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: creates.products,
      },
      finBalanceEntry: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(
        async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
      ),
    };
    service = new MigrationService(prisma as never, context);
    const auth = new AuthService(
      prisma as never,
      { recordEvent: jest.fn() } as never,
      {} as never,
      context,
      {} as never,
      {} as never,
      {} as never,
      profile,
    );
    await auth.reloadFromDb();
    const requestContext = new RequestContextService();
    const module = await Test.createTestingModule({
      controllers: [MigrationController],
      providers: [
        { provide: MigrationService, useValue: service },
        { provide: AuthService, useValue: auth },
        { provide: PrismaService, useValue: prisma },
        { provide: TenantContextService, useValue: context },
        { provide: RequestContextService, useValue: requestContext },
        { provide: DeploymentProfileService, useValue: profile },
        AuthGuard,
        PermissionsGuard,
        { provide: APP_GUARD, useClass: TenantGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    );
    const tenantMiddleware = new TenantInjectionMiddleware(
      auth,
      context,
      prisma as never,
      profile,
    );
    const requestMiddleware = new RequestContextMiddleware(requestContext);
    app.use(requestMiddleware.use.bind(requestMiddleware));
    app.use(tenantMiddleware.use.bind(tenantMiddleware));
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    creates.companies.mockResolvedValue({ id: 'company-new' });
    creates.products.mockResolvedValue({ id: 'product-new' });
    creates.balances.mockResolvedValue({ id: 'balance-new' });
    creates.events.mockResolvedValue({});
    creates.roles.mockResolvedValue({});
  });
  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
    else process.env.AUTH_SESSION_SECRET = previousSecret;
  });
  function post(
    route: Route,
    user: AuthUser | null = actor,
    json = JSON.stringify(route.mapping),
    attach = true,
  ) {
    const call = request(app.getHttpServer()).post(`/migration/${route.route}`);
    if (user) call.set('Authorization', `Bearer ${signToken(user, SECRET)}`);
    call.field('mappingJson', json);
    if (attach)
      call.attach('file', buffers.get(route.route)!, {
        filename: 'Импорт.xlsx',
        contentType:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    return call;
  }
  function noWrites() {
    for (const create of Object.values(creates))
      expect(create).not.toHaveBeenCalled();
  }
  for (const route of routes) {
    it(`${route.route}: refuses an unsigned request with 401 before any write`, async () => {
      expect((await post(route, null)).status).toBe(401);
      noWrites();
    });
    it(`${route.route}: refuses a user without settings.manage with 403, judged on the stored role rather than the token`, async () => {
      const staleSigned = {
        ...denied,
        roles: actor.roles,
        permissions: actor.permissions,
      };
      expect((await post(route, staleSigned)).status).toBe(403);
      noWrites();
    });
    it(`${route.route}: refuses a missing file with 400 before any write`, async () => {
      expect(
        (await post(route, actor, JSON.stringify(route.mapping), false)).status,
      ).toBe(400);
      noWrites();
    });
    it(`${route.route}: refuses malformed mapping JSON with 400 before any write`, async () => {
      expect((await post(route, actor, '{')).status).toBe(400);
      noWrites();
    });
    it(`${route.route}: imports a small workbook with 201 and writes into the caller's tenant`, async () => {
      const response = await post(route);
      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        total: 1,
        imported: 1,
        skipped: 0,
        errors: [],
      });
      expect(creates[route.route]).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ tenantId: TENANT }),
        }),
      );
      expect(creates[route.route].mock.calls[0][0].data.tenantId).not.toBe(
        FOREIGN,
      );
    });
  }
});
