import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { AuditService } from '../users/audit.service';
import {
  EMAIL_EXTRACTION_SETTINGS_KEY,
  EmailExtractionSettingsService,
  type EmailExtractionPolicySnapshot,
} from './email-extraction-settings.service';

// Explicit opt-in: never run against an implicit developer/production database.
const enabled =
  process.env.FEAT066_EMAIL_EXTRACTION_SETTINGS_PG_TESTS === 'true';
const describePostgres = enabled ? describe : describe.skip;
jest.setTimeout(30_000);

describePostgres(
  'FEAT-066 email extraction settings real PostgreSQL contract',
  () => {
    const tenantIds = [randomUUID(), randomUUID()];
    const tenant = new TenantContextService();
    let base: PrismaService;
    let prisma: PrismaService;
    let service: EmailExtractionSettingsService;
    let audit: AuditService;
    const actor = (tenantId = tenantIds[0]) =>
      ({
        id: randomUUID(),
        tenantId,
        login: 'synthetic-settings-pg',
        displayName: 'Synthetic',
        roles: [],
        permissions: ['settings.read', 'settings.manage'],
      }) as AuthUser;
    const owned = { tenantId: { in: tenantIds } };
    const inTenant = <T>(fn: () => T, tenantId = tenantIds[0]) =>
      tenant.run(tenantId, fn);
    const read = (tenantId = tenantIds[0]) =>
      inTenant(() => service.getPolicy(actor(tenantId)), tenantId);
    const save = async (
      threshold: number,
      patterns: string[],
      tenantId = tenantIds[0],
    ) => {
      const current = await read(tenantId);
      return inTenant(
        () =>
          service.updatePolicy(
            {
              expectedPolicyHash: current.policyHash,
              confidenceThreshold: threshold,
              falseSkuPatterns: patterns,
            },
            actor(tenantId),
          ),
        tenantId,
      );
    };

    beforeAll(async () => {
      if (
        !process.env.DATABASE_URL ||
        process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
        process.env.DATABASE_AUTO_CONNECT !== 'true'
      ) {
        throw new Error(
          'FEAT-066 settings PG tests require one explicit disposable DATABASE_URL/TEST_POSTGRES_URL and auto-connect',
        );
      }
      base = new PrismaService(tenant);
      if (!(await base.connectIfConfigured()))
        throw new Error(
          'FEAT-066 settings PG tests did not connect to PostgreSQL',
        );
      prisma = wrapPrismaServiceWithTenantGuard(base);
      audit = new AuditService(prisma, tenant, new RequestContextService());
      service = new EmailExtractionSettingsService(prisma, tenant, audit);
      for (const id of tenantIds) {
        await base.tenant.create({
          data: {
            id,
            name: 'FEAT066 synthetic settings PG',
            slug: `feat066-settings-${id}`,
            defaultCurrency: 'ILS',
            trialEndsAt: new Date('2030-01-01'),
            isTestTenant: true,
          },
        });
      }
    });

    beforeEach(async () => {
      await base.systemSettings.deleteMany({
        where: { ...owned, key: EMAIL_EXTRACTION_SETTINGS_KEY },
      });
      await base.authAuditEvent.deleteMany({ where: owned });
    });
    afterAll(async () => {
      if (!base) return;
      try {
        await base.systemSettings.deleteMany({
          where: { ...owned, key: EMAIL_EXTRACTION_SETTINGS_KEY },
        });
        await base.authAuditEvent.deleteMany({ where: owned });
        await base.tenant.deleteMany({ where: { id: { in: tenantIds } } });
      } finally {
        await base.$disconnect();
      }
    });

    it('persists distinct tenant policies with guarded direct reads while contexts alternate', async () => {
      const a = await save(0.91, ['РУССКИЙ', 'Private A']);
      const b = await save(0.72, ['שלום', 'Private B'], tenantIds[1]);
      for (let i = 0; i < 3; i++) {
        expect(await read()).toEqual(a);
        expect(await read(tenantIds[1])).toEqual(b);
      }
      expect(a.falseSkuPatterns).toEqual(['private a', 'русский']);
      expect(b.falseSkuPatterns).toEqual(['private b', 'שלום']);
      expect(
        await base.systemSettings.count({
          where: { ...owned, key: EMAIL_EXTRACTION_SETTINGS_KEY },
        }),
      ).toBe(2);
      const events = await base.authAuditEvent.findMany({ where: owned });
      expect(events).toHaveLength(2);
      expect(new Set(events.map((event) => event.tenantId))).toEqual(
        new Set(tenantIds),
      );
    });

    it('distinguishes absent defaults, a valid empty list and malformed persisted policy', async () => {
      expect(await read()).toMatchObject({
        revision: 0,
        confidenceThreshold: 0.8,
        falseSkuPatterns: [],
      });
      const empty = await save(0.8, []);
      expect(empty).toMatchObject({ revision: 1, falseSkuPatterns: [] });
      await base.systemSettings.update({
        where: {
          tenantId_key: {
            tenantId: tenantIds[0],
            key: EMAIL_EXTRACTION_SETTINGS_KEY,
          },
        },
        data: { value: '{"broken":true}' },
      });
      await expect(read()).rejects.toMatchObject({
        response: { code: 'EMAIL_EXTRACTION_POLICY_UNAVAILABLE' },
      });
      await expect(
        inTenant(() =>
          service.updatePolicy(
            {
              expectedPolicyHash: empty.policyHash,
              confidenceThreshold: 0.5,
              falseSkuPatterns: [],
            },
            actor(),
          ),
        ),
      ).rejects.toMatchObject({
        response: { code: 'EMAIL_EXTRACTION_POLICY_UNAVAILABLE' },
      });
      expect(await base.authAuditEvent.count({ where: owned })).toBe(1);
    });

    it.each(['initial missing row', 'existing row'])(
      'fences two concurrent edits of one observed hash: %s',
      async (state) => {
        if (state === 'existing row') await save(0.85, ['kept']);
        const current = await read();
        const auditCount = await base.authAuditEvent.count({ where: owned });
        const lockKey = JSON.stringify([
          tenantIds[0],
          EMAIL_EXTRACTION_SETTINGS_KEY,
        ]);
        let release!: () => void;
        let acquired!: () => void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        const held = new Promise<void>((resolve) => {
          acquired = resolve;
        });
        const fence = base.$transaction(
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
            acquired();
            await released;
          },
          { timeout: 15_000 },
        );
        await Promise.race([held, fence]);
        const pending = Promise.allSettled(
          [0.7, 0.9].map((threshold) =>
            inTenant(() =>
              service.updatePolicy(
                {
                  expectedPolicyHash: current.policyHash,
                  confidenceThreshold: threshold,
                  falseSkuPatterns: [`literal-${threshold}`],
                },
                actor(),
              ),
            ),
          ),
        );
        let waiting = 0;
        try {
          const deadline = Date.now() + 3_000;
          do {
            const rows = await base.$queryRaw<Array<{ waiting: bigint }>>`
          SELECT count(*)::bigint AS waiting FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND classid = ((hashtextextended(${lockKey}, 0) >> 32) & 4294967295)::oid
            AND objid = (hashtextextended(${lockKey}, 0) & 4294967295)::oid
        `;
            waiting = Number(rows[0].waiting);
            if (waiting === 2) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          } while (Date.now() < deadline);
        } finally {
          release();
          await fence;
          await pending;
        }
        const results = await pending;
        // Prove both transactions were live and contending, not sequential calls.
        expect(waiting).toBe(2);
        const success = results.filter(
          (
            result,
          ): result is PromiseFulfilledResult<EmailExtractionPolicySnapshot> =>
            result.status === 'fulfilled',
        );
        const rejected = results.filter(
          (result): result is PromiseRejectedResult =>
            result.status === 'rejected',
        );
        expect(success).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toBeInstanceOf(ConflictException);
        expect(rejected[0].reason.getStatus()).toBe(409);
        expect(success[0].value.revision).toBe(current.revision + 1);
        expect(await read()).toEqual(success[0].value);
        expect(
          await base.systemSettings.count({
            where: { ...owned, key: EMAIL_EXTRACTION_SETTINGS_KEY },
          }),
        ).toBe(1);
        expect(await base.authAuditEvent.count({ where: owned })).toBe(
          auditCount + 1,
        );
        const events = await base.authAuditEvent.findMany({
          where: {
            ...owned,
            detailJson: {
              path: ['policyHash'],
              equals: success[0].value.policyHash,
            },
          },
        });
        expect(events).toHaveLength(1);
        expect(events[0].detailJson).toMatchObject({
          previousPolicyHash: current.policyHash,
          revision: current.revision + 1,
        });
      },
    );

    it.each(['initial missing row', 'existing row'])(
      'rolls back policy when the actual PostgreSQL audit write rejects an invalid UUID: %s',
      async (state) => {
        if (state === 'existing row') await save(0.85, ['kept']);
        const current = await read();
        const auditCount = await base.authAuditEvent.count({ where: owned });
        const remembered = jest.spyOn(audit, 'rememberEvent');
        remembered.mockClear();
        await expect(
          inTenant(() =>
            service.updatePolicy(
              {
                expectedPolicyHash: current.policyHash,
                confidenceThreshold: 0.12,
                falseSkuPatterns: ['must-rollback'],
              },
              { ...actor(), id: 'not-a-uuid' },
            ),
          ),
        ).rejects.toThrow(/uuid/i);
        expect(await read()).toEqual(current);
        expect(
          await base.systemSettings.count({
            where: { ...owned, key: EMAIL_EXTRACTION_SETTINGS_KEY },
          }),
        ).toBe(state === 'existing row' ? 1 : 0);
        expect(await base.authAuditEvent.count({ where: owned })).toBe(
          auditCount,
        );
        expect(remembered).not.toHaveBeenCalled();
        remembered.mockRestore();
      },
    );
  },
);
