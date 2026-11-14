import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ForbiddenException } from '@nestjs/common';
import { TestUtilsController } from './test-utils.controller';
import { TestUtilsService } from './test-utils.service';

jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return { ...actual, rmSync: jest.fn(actual.rmSync) };
});

// The RFQ-intake browser specs that used /test/u5-rfq-intake/setup are gone, so
// the setup fixture itself is no longer covered here. What stays is the route's
// safety gate (the route still exists) and the shared tenant teardown.

describe('RFQ intake fixture route is locked to the Playwright harness', () => {
  const originalEnv = { ...process.env };
  const setup = jest.fn().mockResolvedValue({ tenantId: 'tenant-1' });
  const controller = new TestUtilsController({
    setupU5RfqIntake: setup,
  } as never);

  beforeEach(() => {
    setup.mockClear();
    process.env.NODE_ENV = 'test';
    process.env.PLAYWRIGHT_E2E = 'true';
    process.env.U5_DB_FIXTURES = 'true';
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
  ])('denies %s', async (_label, secret, nodeEnv, playwright, fixtures) => {
    process.env.NODE_ENV = nodeEnv;
    process.env.PLAYWRIGHT_E2E = playwright;
    process.env.U5_DB_FIXTURES = fixtures;

    await expect(controller.setupU5RfqIntake(secret)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(setup).not.toHaveBeenCalled();
  });

  it('serves the fixture when every lock passes', async () => {
    await expect(controller.setupU5RfqIntake('secret')).resolves.toEqual({
      tenantId: 'tenant-1',
    });
  });
});

describe('Test tenant teardown', () => {
  const originalUploadsDir = process.env.UPLOADS_DIR;
  let uploadsDir: string;

  const attachmentDir = (tenantId: string) =>
    path.join(uploadsDir, 'attachments', tenantId);
  const writeAttachment = (tenantId: string, name = 'file.txt') => {
    fs.mkdirSync(attachmentDir(tenantId), { recursive: true });
    fs.writeFileSync(path.join(attachmentDir(tenantId), name), 'data');
  };

  /** In-memory tenant table behind the Prisma calls teardown makes. */
  function harness(options: { tenant?: boolean; isTestTenant?: boolean } = {}) {
    const state = {
      tenantExists: options.tenant ?? true,
      failTransactions: 0,
      attachmentDeletes: [] as unknown[],
    };
    const tx = new Proxy<Record<string, unknown>>(
      {},
      {
        get: (_target, model) => {
          if (model === 'tenant') {
            return {
              delete: jest.fn(async () => {
                state.tenantExists = false;
                return {};
              }),
            };
          }
          return {
            deleteMany: jest.fn(async (args: unknown) => {
              if (model === 'attachment') state.attachmentDeletes.push(args);
              return { count: 0 };
            }),
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          };
        },
      },
    );
    const prisma = {
      tenant: {
        findUnique: jest.fn(async () =>
          state.tenantExists
            ? { isTestTenant: options.isTestTenant ?? true }
            : null,
        ),
      },
      portalUserTenant: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => unknown) => {
          if (state.failTransactions > 0) {
            state.failTransactions -= 1;
            throw new Error('database unavailable');
          }
          return callback(tx);
        },
      ),
    };
    const auth = { reloadFromDb: jest.fn().mockResolvedValue(undefined) };
    const service = new TestUtilsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      auth as never,
    );
    return { state, prisma, auth, service };
  }

  beforeEach(() => {
    uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-spec-'));
    process.env.UPLOADS_DIR = uploadsDir;
  });

  afterEach(() => {
    if (originalUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = originalUploadsDir;
    fs.rmSync(uploadsDir, { recursive: true, force: true });
  });

  it('removes the tenant and its attachment files but leaves other tenants files alone', async () => {
    writeAttachment('tenant-a');
    writeAttachment('tenant-b');
    const { state, auth, service } = harness();

    await service.teardown('tenant-a');

    expect(state.tenantExists).toBe(false);
    expect(auth.reloadFromDb).toHaveBeenCalledTimes(1);
    expect(state.attachmentDeletes).toEqual([
      { where: { tenantId: 'tenant-a' } },
    ]);
    expect(fs.existsSync(attachmentDir('tenant-a'))).toBe(false);
    expect(fs.existsSync(attachmentDir('tenant-b'))).toBe(true);
  });

  it('refuses to delete a tenant that is not a test tenant', async () => {
    writeAttachment('real-tenant');
    const { state, service } = harness({ isTestTenant: false });

    await expect(service.teardown('real-tenant')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(state.tenantExists).toBe(true);
    expect(fs.existsSync(attachmentDir('real-tenant'))).toBe(true);
  });

  it.each(['', '.', '..', '../other', 'a/../..'])(
    'refuses a tenant id that would escape the attachments folder: %s',
    async (tenantId) => {
      const { prisma, service } = harness();

      await expect(service.teardown(tenantId)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.tenant.findUnique).not.toHaveBeenCalled();
    },
  );

  it('keeps the tenant when the attachment folder is busy, and finishes on retry', async () => {
    writeAttachment('tenant-a');
    const { state, prisma, service } = harness();
    jest.mocked(fs.rmSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('directory busy'), { code: 'EBUSY' });
    });

    await expect(service.teardown('tenant-a')).rejects.toMatchObject({
      code: 'EBUSY',
    });
    expect(state.tenantExists).toBe(true);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(fs.existsSync(attachmentDir('tenant-a'))).toBe(true);

    await service.teardown('tenant-a');
    expect(state.tenantExists).toBe(false);
    expect(fs.existsSync(attachmentDir('tenant-a'))).toBe(false);
  });

  it('can be retried after the database step fails with the files already removed', async () => {
    writeAttachment('tenant-a');
    const { state, service } = harness();
    state.failTransactions = 1;

    await expect(service.teardown('tenant-a')).rejects.toThrow(
      'database unavailable',
    );
    expect(fs.existsSync(attachmentDir('tenant-a'))).toBe(false);
    expect(state.tenantExists).toBe(true);

    await service.teardown('tenant-a');
    expect(state.tenantExists).toBe(false);
  });

  it('still cleans a leftover attachment folder after the tenant row is already gone', async () => {
    writeAttachment('tenant-a');
    const { prisma, auth, service } = harness({ tenant: false });

    await service.teardown('tenant-a');

    expect(auth.reloadFromDb).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(attachmentDir('tenant-a'))).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
