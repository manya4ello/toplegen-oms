import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HealthController } from './health.controller';

describe('HealthController readiness', () => {
  const originalEnv = { ...process.env };
  let storageRoot: string;

  beforeEach(() => {
    storageRoot = mkdtempSync(join(tmpdir(), 'toplegen-health-'));
    process.env.STORAGE_DRIVER = 'local';
    process.env.STORAGE_LOCAL_ROOT = storageRoot;
    delete process.env.UPLOADS_DIR;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    rmSync(storageRoot, { recursive: true, force: true });
  });

  it('reports critical readiness without exposing configuration values', async () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('_prisma_migrations')) return [{ failed: false }];
        if (sql.includes('smtp_imap_connections')) return [{ configured: true }];
        if (sql.includes('messenger_connections')) return [{ configured: false }];
        return [{ ok: 1 }];
      }),
    };
    const response = { status: jest.fn() };
    const controller = new HealthController(prisma as never);

    const result = await controller.readiness(response as never);

    expect(response.status).toHaveBeenCalledWith(200);
    expect(result.status).toBe('ready');
    expect(result.checks).toMatchObject({
      database: 'ready',
      migrations: 'ready',
      storage: 'ready',
      emailPoller: 'configured',
      messenger: 'not_configured',
    });
    expect(JSON.stringify(result)).not.toContain(storageRoot);
  });

  it('returns degraded and 503 when database readiness fails', async () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(async () => {
        throw new Error('database unavailable');
      }),
    };
    const response = { status: jest.fn() };
    const controller = new HealthController(prisma as never);

    const result = await controller.readiness(response as never);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(result.status).toBe('degraded');
    expect(result.checks.database).toBe('unavailable');
  });
});
