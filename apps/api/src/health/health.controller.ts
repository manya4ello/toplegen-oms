import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../database/prisma.service';
import { SkipTenantGuard } from '../common/tenant.guard';

@Controller('health')
@SkipTenantGuard()
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @HttpCode(200)
  async check() {
    let db = false;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      db = true;
    } catch {
      db = false;
    }

    return {
      status: 'ok',
      db,
      ts: new Date().toISOString(),
      version: process.env.npm_package_version ?? '0.0.0',
    };
  }

  @Get('readiness')
  async readiness(@Res({ passthrough: true }) response: Response) {
    let database: 'ready' | 'unavailable' = 'unavailable';
    let migrations: 'ready' | 'failed' | 'unknown' = 'unknown';
    let emailPoller: 'configured' | 'idle' | 'unknown' = 'unknown';
    let messenger: 'configured' | 'not_configured' | 'unknown' = 'unknown';

    try {
      await this.prisma.$queryRawUnsafe('SELECT 1');
      database = 'ready';
      const [migrationState] = await this.prisma.$queryRawUnsafe<
        Array<{ failed: boolean }>
      >(`
        SELECT EXISTS (
          SELECT 1 FROM "_prisma_migrations"
          WHERE "finished_at" IS NULL AND "rolled_back_at" IS NULL
        ) AS "failed"
      `);
      migrations = migrationState?.failed ? 'failed' : 'ready';

      const [emailState] = await this.prisma.$queryRawUnsafe<
        Array<{ configured: boolean }>
      >(`SELECT EXISTS (SELECT 1 FROM "smtp_imap_connections" WHERE "isActive" = true) AS "configured"`);
      emailPoller = emailState?.configured ? 'configured' : 'idle';

      const [messengerState] = await this.prisma.$queryRawUnsafe<
        Array<{ configured: boolean }>
      >(`SELECT EXISTS (SELECT 1 FROM "messenger_connections" WHERE "isActive" = true) AS "configured"`);
      messenger = messengerState?.configured ? 'configured' : 'not_configured';
    } catch {
      database = 'unavailable';
    }

    let storage: 'ready' | 'unavailable' | 'not_configured' = 'not_configured';
    const storageDriver = process.env.STORAGE_DRIVER?.trim() || 'local';
    if (storageDriver === 'local') {
      const storageRoot = resolve(
        process.env.UPLOADS_DIR?.trim() ||
          process.env.STORAGE_LOCAL_ROOT?.trim() ||
          './uploads',
      );
      try {
        await access(storageRoot, constants.R_OK | constants.W_OK);
        storage = 'ready';
      } catch {
        storage = 'unavailable';
      }
    } else if (storageDriver === 's3') {
      storage =
        process.env.STORAGE_S3_ENDPOINT &&
        process.env.STORAGE_S3_BUCKET &&
        process.env.STORAGE_S3_ACCESS_KEY_ID &&
        process.env.STORAGE_S3_SECRET_ACCESS_KEY
          ? 'ready'
          : 'not_configured';
    }

    const ai =
      process.env.OPENAI_API_KEY?.trim() || process.env.OPENAI_BASE_URL?.trim()
        ? 'configured'
        : 'not_configured';
    const criticalReady =
      database === 'ready' && migrations === 'ready' && storage === 'ready';
    response.status(criticalReady ? 200 : 503);

    return {
      status: criticalReady ? 'ready' : 'degraded',
      checks: {
        database,
        migrations,
        storage,
        scheduler: 'in_process',
        queue: process.env.REDIS_URL?.trim() ? 'configured' : 'not_configured',
        emailPoller,
        messenger,
        ai,
      },
      timestamp: new Date().toISOString(),
    };
  }
}
