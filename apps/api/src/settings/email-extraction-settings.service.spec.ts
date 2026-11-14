import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { EmailExtractionSettingsService } from './email-extraction-settings.service';

// Rules that need real PostgreSQL (tenant rows kept apart while contexts alternate, concurrent
// edits of one hash, policy and audit rolling back together) are in
// email-extraction-settings.pg.spec.ts. This file covers the policy rules on a tiny row store.

const KEY = 'inbox.extraction.matching';
const HASH = /^[a-f0-9]{64}$/;
const actor = (tenantId = 'tenant-a') =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    tenantId,
    login: 'operator',
    roles: [],
    permissions: ['settings.read', 'settings.manage'],
  }) as AuthUser;

function harness() {
  const tenant = new TenantContextService();
  const rows = new Map<string, string>();
  const events: Array<Record<string, unknown>> = [];
  const systemSettings = {
    findUnique: async ({
      where,
    }: {
      where: { tenantId_key: { tenantId: string; key: string } };
    }) => {
      const id = where.tenantId_key;
      const value = rows.get(`${id.tenantId}:${id.key}`);
      return value === undefined ? null : { ...id, value };
    },
    upsert: async ({
      create,
    }: {
      create: { tenantId: string; key: string; value: string };
    }) => {
      rows.set(`${create.tenantId}:${create.key}`, create.value);
      return create;
    },
  };
  const prisma = {
    connectionEnabled: true,
    systemSettings,
    authAuditEvent: { findMany: jest.fn(async () => []) },
    $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $executeRaw: jest.fn().mockResolvedValue(1),
        systemSettings,
        authAuditEvent: {
          upsert: async ({ create }: { create: Record<string, unknown> }) => {
            events.push(create);
            return create;
          },
        },
      }),
    ),
  };
  const audit = new AuditService(
    prisma as never,
    tenant,
    new RequestContextService(),
  );
  const service = new EmailExtractionSettingsService(
    prisma as never,
    tenant,
    audit,
  );
  return { service, prisma, audit, tenant, rows, events };
}

describe('email extraction matching policy', () => {
  let h: ReturnType<typeof harness>;
  const inTenant = <T>(fn: () => T) => h.tenant.run('tenant-a', fn);
  const read = () => inTenant(() => h.service.getPolicy(actor()));
  const update = (body: unknown, who = actor()) =>
    inTenant(() => h.service.updatePolicy(body, who));
  const save = async (
    confidenceThreshold: number,
    falseSkuPatterns: unknown = [],
  ) =>
    update({
      expectedPolicyHash: (await read()).policyHash,
      confidenceThreshold,
      falseSkuPatterns,
    });
  const persist = (value: unknown) =>
    h.rows.set(
      `tenant-a:${KEY}`,
      typeof value === 'string' ? value : JSON.stringify(value),
    );

  beforeEach(() => {
    h = harness();
  });

  describe('reading', () => {
    it('returns typed defaults for a tenant without a saved policy and writes nothing', async () => {
      const result = await read();
      expect(result).toMatchObject({
        schemaVersion: 1,
        revision: 0,
        confidenceThreshold: 0.8,
        falseSkuPatterns: [],
      });
      expect(result.policyHash).toMatch(HASH);
      expect(result.patternsHash).toMatch(HASH);
      expect(h.rows.size).toBe(0);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['not JSON', 'not-json'],
      ['an empty object', '{}'],
      [
        'an unknown schema version',
        {
          schemaVersion: 2,
          revision: 1,
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
        },
      ],
      [
        'a revision of zero',
        {
          schemaVersion: 1,
          revision: 0,
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
        },
      ],
      [
        'a fractional revision',
        {
          schemaVersion: 1,
          revision: 1.5,
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
        },
      ],
      [
        'an extra field',
        {
          schemaVersion: 1,
          revision: 1,
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
          mode: 'regex',
        },
      ],
      [
        'patterns that are not in canonical form',
        {
          schemaVersion: 1,
          revision: 1,
          confidenceThreshold: 0.8,
          falseSkuPatterns: [' ABC '],
        },
      ],
    ])(
      'reports the policy as unavailable instead of using defaults when the saved row is %s',
      async (_name, saved) => {
        persist(saved);
        const stored = h.rows.get(`tenant-a:${KEY}`);

        await expect(read()).rejects.toMatchObject({
          response: { code: 'EMAIL_EXTRACTION_POLICY_UNAVAILABLE' },
        });
        await expect(
          update({
            expectedPolicyHash: 'a'.repeat(64),
            confidenceThreshold: 0.5,
            falseSkuPatterns: [],
          }),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(h.rows.get(`tenant-a:${KEY}`)).toBe(stored);
        expect(h.events).toHaveLength(0);
      },
    );
  });

  describe('saving', () => {
    it.each([0, 1])(
      'keeps the confidence threshold boundary %s and records it durably',
      async (threshold) => {
        const result = await save(threshold);
        expect(result.confidenceThreshold).toBe(threshold);
        expect(await read()).toEqual(result);
        expect(JSON.parse(h.rows.get(`tenant-a:${KEY}`)!)).toEqual({
          schemaVersion: 1,
          revision: 1,
          confidenceThreshold: threshold,
          falseSkuPatterns: [],
        });
      },
    );

    it('stores patterns as trimmed, lower-cased, de-duplicated, sorted literals in RU/EN/HE', async () => {
      const result = await save(0.91, [
        ' ABC ',
        'abc',
        ' ДЕТАЛЬ ',
        'שלום',
        '.*',
        'é',
        'É',
      ]);
      expect(result.falseSkuPatterns).toEqual([
        '.*',
        'abc',
        'é',
        'деталь',
        'שלום',
      ]);
      expect(await read()).toEqual(result);
    });

    it('writes one audit event with hashes and counts but never the patterns themselves', async () => {
      await h.audit.listEvents();
      await save(0.91, ['деталь']);

      expect(h.events).toHaveLength(1);
      expect(h.events[0]).toMatchObject({
        tenantId: 'tenant-a',
        actorUserId: actor().id,
        actorLogin: 'operator',
        action: 'settings.email_extraction_updated',
      });
      expect(JSON.stringify(h.events)).not.toContain('деталь');
      // The in-process audit feed must be refreshed from the database after the save.
      await h.audit.listEvents();
      expect(h.prisma.authAuditEvent.findMany).toHaveBeenCalledTimes(2);
    });

    it('counts Unicode code points, not UTF-16 units, against the literal length limit', async () => {
      const patterns = Array.from(
        { length: 50 },
        (_, i) => `${String(i).padStart(2, '0')}${'😀'.repeat(158)}`,
      );
      expect((await save(0.8, patterns)).falseSkuPatterns).toHaveLength(50);
    });

    it('revisions advance by one and a save of identical values still invalidates the old hash', async () => {
      const current = await read();
      const body = {
        expectedPolicyHash: current.policyHash,
        confidenceThreshold: 0.8,
        falseSkuPatterns: [],
      };
      const first = await update(body);

      await expect(update(body)).rejects.toBeInstanceOf(ConflictException);
      expect(first.revision).toBe(1);
      expect(first.policyHash).not.toBe(current.policyHash);
      expect(await read()).toEqual(first);
      expect(h.events).toHaveLength(1);
    });

    it('refuses to advance a revision that is already the largest safe integer', async () => {
      persist({
        schemaVersion: 1,
        revision: Number.MAX_SAFE_INTEGER,
        confidenceThreshold: 0.8,
        falseSkuPatterns: [],
      });
      const current = await read();
      await expect(
        update({
          expectedPolicyHash: current.policyHash,
          confidenceThreshold: 0.5,
          falseSkuPatterns: [],
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(h.events).toHaveLength(0);
    });
  });

  describe('rejected requests change nothing', () => {
    const nothingWritten = () => {
      expect(h.rows.size).toBe(0);
      expect(h.events).toHaveLength(0);
      expect(h.prisma.$transaction).not.toHaveBeenCalled();
    };

    it.each([-0.1, 1.01, NaN, Infinity, -Infinity, '0.8', null])(
      'rejects confidence threshold %p',
      async (threshold) => {
        const current = await read();
        await expect(
          update({
            expectedPolicyHash: current.policyHash,
            confidenceThreshold: threshold,
            falseSkuPatterns: [],
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
        nothingWritten();
      },
    );

    it.each([
      ['a missing list', null],
      ['a string instead of a list', 'sku'],
      ['a blank literal', [' ']],
      ['a number', [12]],
      ['an object', [{ regex: '.*' }]],
      ['more than 50 literals', Array(51).fill('a')],
      ['a literal longer than 160 code points', ['😀'.repeat(161)]],
    ])('rejects a pattern list with %s', async (_name, patterns) => {
      await expect(save(0.8, patterns)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      nothingWritten();
    });

    it.each([
      ['no body', null],
      ['an array body', []],
      ['an empty body', {}],
      [
        'a malformed hash',
        {
          expectedPolicyHash: 'bad',
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
        },
      ],
      [
        'a hash given as a one-element list',
        {
          expectedPolicyHash: ['a'.repeat(64)],
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
        },
      ],
      [
        'an extra executable-looking field',
        {
          expectedPolicyHash: 'a'.repeat(64),
          confidenceThreshold: 0.8,
          falseSkuPatterns: [],
          mode: 'regex',
        },
      ],
      [
        'a misspelled field of the right count',
        {
          expectedPolicyHash: 'a'.repeat(64),
          confidenceThreshold: 0.8,
          falseSkuPattern: [],
        },
      ],
    ])('rejects a request with %s', async (_name, body) => {
      await expect(update(body)).rejects.toBeInstanceOf(BadRequestException);
      nothingWritten();
    });
  });

  describe('who may use it', () => {
    it('denies an actor from another tenant before reading or writing', async () => {
      await expect(
        inTenant(() => h.service.getPolicy(actor('tenant-b'))),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(update({}, actor('tenant-b'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(h.rows.size).toBe(0);
    });

    it('is unavailable without a database and never keeps a memory-only policy', async () => {
      h.prisma.connectionEnabled = false;
      await expect(read()).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(update({})).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(h.rows.size).toBe(0);
    });
  });
});
