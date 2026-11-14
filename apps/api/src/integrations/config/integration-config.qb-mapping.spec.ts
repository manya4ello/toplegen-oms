import { BadRequestException } from '@nestjs/common';
import { IntegrationConfigService } from './integration-config.service';
import type { QuickBooksAccountMapping } from './integration-config.types';

// Risk: a tenant's QuickBooks account codes are stored and read back per
// tenant. One tenant must never read or overwrite another tenant's mapping.

const MAPPING_A: QuickBooksAccountMapping = {
  salesRevenue: '4001',
  accountsReceivable: '1201',
  costOfGoods: '5001',
  freightLandedCost: '5101',
  accountsPayable: '2001',
  customerDeposits: '2101',
};
const MAPPING_B: QuickBooksAccountMapping = {
  salesRevenue: '4900',
  accountsReceivable: '1900',
  costOfGoods: '5900',
  freightLandedCost: '5990',
  accountsPayable: '2900',
  customerDeposits: '2990',
};

type Key = { tenantId_provider: { tenantId: string; provider: string } };

/** In-memory stand-in for the integrationConfig table, keyed like the real unique index. */
function fakePrisma() {
  const rows = new Map<
    string,
    {
      tenantId: string;
      provider: string;
      credentialsJson: string;
      isActive: boolean;
    }
  >();
  const k = (key: Key) =>
    `${key.tenantId_provider.tenantId}|${key.tenantId_provider.provider}`;
  const integrationConfig = {
    findUnique: jest.fn(
      async ({ where }: { where: Key }) => rows.get(k(where)) ?? null,
    ),
    upsert: jest.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: Key;
        create: {
          tenantId: string;
          provider: string;
          credentialsJson: string;
          isActive: boolean;
        };
        update: { credentialsJson: string };
      }) => {
        const existing = rows.get(k(where));
        const next = existing ? { ...existing, ...update } : create;
        rows.set(k(where), next);
        return next;
      },
    ),
  };
  return { prisma: { integrationConfig }, rows, integrationConfig };
}

describe('IntegrationConfigService QuickBooks account mapping', () => {
  const previousSecret = process.env.INTEGRATION_SECRET;
  beforeAll(() => {
    process.env.INTEGRATION_SECRET = 'test-secret-at-least-16-chars';
  });
  afterAll(() => {
    if (previousSecret === undefined) delete process.env.INTEGRATION_SECRET;
    else process.env.INTEGRATION_SECRET = previousSecret;
  });

  function make() {
    const fake = fakePrisma();
    const service = new IntegrationConfigService(
      fake.prisma as never,
      {} as never,
    );
    jest
      .spyOn((service as any).logger, 'log')
      .mockImplementation(() => undefined);
    return { service, ...fake };
  }

  it('returns the mapping saved by the same tenant', async () => {
    const { service } = make();
    await service.saveQbMapping('tenant-a', MAPPING_A);
    await expect(service.getQbMapping('tenant-a')).resolves.toEqual(MAPPING_A);
  });

  it('keeps each tenant mapping separate', async () => {
    const { service } = make();
    await service.saveQbMapping('tenant-a', MAPPING_A);
    await service.saveQbMapping('tenant-b', MAPPING_B);

    await expect(service.getQbMapping('tenant-a')).resolves.toEqual(MAPPING_A);
    await expect(service.getQbMapping('tenant-b')).resolves.toEqual(MAPPING_B);
  });

  it('returns null for a tenant that never saved a mapping, even if another tenant did', async () => {
    const { service } = make();
    await service.saveQbMapping('tenant-a', MAPPING_A);
    await expect(service.getQbMapping('tenant-b')).resolves.toBeNull();
  });

  it('saving writes only the row of the saving tenant', async () => {
    const { service, rows } = make();
    await service.saveQbMapping('tenant-a', MAPPING_A);
    await service.saveQbMapping('tenant-b', MAPPING_B);
    await service.saveQbMapping('tenant-a', {
      ...MAPPING_A,
      salesRevenue: '4002',
    });

    expect([...rows.keys()].sort()).toEqual([
      'tenant-a|quickbooks',
      'tenant-b|quickbooks',
    ]);
    await expect(service.getQbMapping('tenant-b')).resolves.toEqual(MAPPING_B);
    await expect(service.getQbMapping('tenant-a')).resolves.toEqual({
      ...MAPPING_A,
      salesRevenue: '4002',
    });
  });

  it('refuses a non-numeric account code and stores nothing', async () => {
    const { service, integrationConfig } = make();
    await expect(
      service.saveQbMapping('tenant-a', { ...MAPPING_A, costOfGoods: 'COGS' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(integrationConfig.upsert).not.toHaveBeenCalled();
  });
});
