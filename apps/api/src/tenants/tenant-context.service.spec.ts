import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { TenantContextService } from '../common/tenant-context.service';
import { TenantsService } from './tenants.service';
import { PrismaService } from '../database/prisma.service';

const mockPrismaNoDb = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};

describe('TenantContextService', () => {
  let service: TenantContextService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TenantContextService],
    }).compile();

    service = module.get<TenantContextService>(TenantContextService);
  });

  // ── getTenantId ─────────────────────────────────────────────────────────────

  describe('getTenantId', () => {
    it('returns "default" when no context has been established', () => {
      // Outside any run() call the AsyncLocalStorage store is undefined,
      // so the service falls back to the literal string "default".
      expect(service.getTenantId()).toBe('default');
    });

    it('returns the tenantId set by run()', () => {
      let captured: string | undefined;
      service.run('tenant-abc', () => {
        captured = service.getTenantId();
      });
      expect(captured).toBe('tenant-abc');
    });

    it('returns distinct tenantIds for sequential run() calls', () => {
      let first: string | undefined;
      let second: string | undefined;

      service.run('tenant-001', () => {
        first = service.getTenantId();
      });

      service.run('tenant-002', () => {
        second = service.getTenantId();
      });

      expect(first).toBe('tenant-001');
      expect(second).toBe('tenant-002');
    });
  });

  // ── run — context isolation ─────────────────────────────────────────────────

  describe('run — context isolation', () => {
    it('executes the callback synchronously and returns its value', () => {
      const result = service.run('t-1', () => 42);
      expect(result).toBe(42);
    });

    it('inner tenantId does not overwrite the outer context after the nested run() completes', () => {
      let outerBefore: string | undefined;
      let inner: string | undefined;
      let outerAfter: string | undefined;

      service.run('outer-tenant', () => {
        outerBefore = service.getTenantId();

        service.run('inner-tenant', () => {
          inner = service.getTenantId();
        });

        outerAfter = service.getTenantId();
      });

      expect(outerBefore).toBe('outer-tenant');
      expect(inner).toBe('inner-tenant');
      expect(outerAfter).toBe('outer-tenant'); // restored after inner run
    });

    it('reverts to "default" once run() finishes (no context leaks)', () => {
      service.run('ephemeral-tenant', () => {
        /* noop inside */
      });
      expect(service.getTenantId()).toBe('default');
    });

    it('works correctly for async callbacks (preserves tenantId across await)', async () => {
      const result = await service.run('async-tenant', async () => {
        await Promise.resolve();
        return service.getTenantId();
      });
      expect(result).toBe('async-tenant');
    });
  });
});

// ── TenantsService (no-DB path) ───────────────────────────────────────────────

describe('TenantsService — connectionEnabled: false', () => {
  let tenants: TenantsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TenantsService,
        { provide: PrismaService, useValue: mockPrismaNoDb },
      ],
    }).compile();

    tenants = module.get<TenantsService>(TenantsService);
  });

  it('getTenant returns a fallback record with the given tenantId', async () => {
    const record = await tenants.getTenant('my-tenant-id');
    expect(record.id).toBe('my-tenant-id');
    expect(record.name).toBe('Default');
    expect(record.status).toBe('trial_active');
  });

  it('createTenant throws BadRequestException when DB is disabled', async () => {
    await expect(
      tenants.createTenant({
        name: 'Acme',
        country: 'IL',
        defaultLocale: 'en',
        defaultCurrency: 'USD',
        slug: 'acme-co',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('checkSlugAvailability returns { available: true } for a valid slug when DB is disabled', async () => {
    const result = await tenants.checkSlugAvailability('my-valid-slug');
    expect(result).toEqual({ available: true });
  });

  it('checkSlugAvailability returns { available: false } for an invalid slug format', async () => {
    const result = await tenants.checkSlugAvailability('-bad-slug-');
    expect(result).toEqual({ available: false });
  });

  it('updateTenant throws BadRequestException when DB is disabled', async () => {
    await expect(
      tenants.updateTenant('some-id', { name: 'New Name' }),
    ).rejects.toThrow(BadRequestException);
  });
});
