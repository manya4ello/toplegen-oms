/**
 * Tenant isolation rules that do not need a database round trip: what the
 * services ask for, and what their process-wide memory keeps.
 *
 * Rows live in `cross-tenant-isolation.pg.spec.ts`, which proves the same reads
 * and writes on PostgreSQL. The stub below behaves like a table, not like a guard:
 * a query without a tenant filter returns every tenant's rows, so a service that
 * forgets the filter leaks here too.
 */
import { NotFoundException } from '@nestjs/common';
import { CompaniesService } from '../companies/companies.service';
import { LandedCostService } from '../landed-cost/landed-cost.service';
import { PricingService } from '../pricing/pricing.service';
import { SystemSettingsService } from '../settings/system-settings.service';

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([field, expected]) => {
    if (field === 'OR')
      return (expected as Row[]).some((branch) => matches(row, branch));
    if (expected && typeof expected === 'object' && 'in' in expected) {
      return (expected.in as unknown[]).includes(row[field]);
    }
    return row[field] === expected;
  });
}

function table(rows: Row[] = []) {
  return {
    rows,
    findMany: jest.fn(async (args?: { where?: Row }) =>
      rows.filter((row) => matches(row, args?.where)),
    ),
    findFirst: jest.fn(
      async (args?: { where?: Row }) =>
        rows.find((row) => matches(row, args?.where)) ?? null,
    ),
    count: jest.fn(
      async (args?: { where?: Row }) =>
        rows.filter((row) => matches(row, args?.where)).length,
    ),
    create: jest.fn(async ({ data }: { data: Row }) => (rows.push(data), data)),
    upsert: jest.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: Row;
        create: Row;
        update: Row;
      }) => {
        const existing = rows.find((row) =>
          where.tenantId_key
            ? matches(row, where.tenantId_key)
            : matches(row, where),
        );
        if (existing) return Object.assign(existing, update);
        rows.push(create);
        return create;
      },
    ),
  };
}

const pricingRule = (id: string, tenantId: string): Row => ({
  id,
  tenantId,
  name: `Rule ${id}`,
  scopeType: 'global',
  scopeValue: null,
  ruleType: 'markup_pct',
  ruleValue: '30',
  priority: 0,
  validFrom: null,
  validUntil: null,
  isActive: true,
  notes: null,
  createdBy: 'alice',
  createdAt: new Date(),
});

describe('tenant isolation without a database', () => {
  let currentTenant = 'tenant-a';
  const tenantContext = { getTenantId: () => currentTenant };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const asTenant = (tenantId: string) => {
    currentTenant = tenantId;
  };

  beforeEach(() => asTenant('tenant-a'));

  describe('company history reads', () => {
    const companyId = 'company-shared-id';

    function companies(tables: Row) {
      return new CompaniesService(
        { connectionEnabled: true, ...tables } as never,
        audit as never,
        tenantContext as never,
      );
    }

    it('lists activities of the current tenant for a company id both tenants know', async () => {
      const activity = (id: string, tenantId: string) => ({
        id,
        tenantId,
        companyId,
        date: new Date(),
        type: 'call',
        title: `Call ${tenantId}`,
        body: null,
        createdBy: 'Alice',
        attachments: [],
      });
      const service = companies({
        crmActivity: table([
          activity('a', 'tenant-a'),
          activity('b', 'tenant-b'),
        ]),
      });

      const seenByA = await service.listActivities(companyId);
      asTenant('tenant-b');
      const seenByB = await service.listActivities(companyId);
      asTenant('tenant-c');
      const seenByC = await service.listActivities(companyId);

      expect(seenByA.items.map((item) => item.title)).toEqual([
        'Call tenant-a',
      ]);
      expect(seenByB.items.map((item) => item.title)).toEqual([
        'Call tenant-b',
      ]);
      expect(seenByC.items).toEqual([]);
    });

    it('lists channels of the current tenant for a company id both tenants know', async () => {
      const channel = (id: string, tenantId: string) => ({
        id,
        tenantId,
        companyId,
        platform: 'telegram',
        externalId: tenantId,
        label: 'Group',
        capabilities: ['general'],
        isActive: true,
        createdAt: new Date(),
      });
      const service = companies({
        crmCompanyChannel: table([
          channel('a', 'tenant-a'),
          channel('b', 'tenant-b'),
        ]),
      });

      const seenByA = await service.listChannels(companyId);
      asTenant('tenant-c');
      const seenByC = await service.listChannels(companyId);

      expect(seenByA.items.map((item) => item.externalId)).toEqual([
        'tenant-a',
      ]);
      expect(seenByC.items).toEqual([]);
    });
  });

  // The fresh instances here hide a live defect, reported to the owner: production
  // has one instance per process, so one tenant's set() is what another tenant's
  // get() reads, and a restart loads only the 'default' tenant. These tests stay as
  // they were until that is decided; the rows are proved in the PostgreSQL file.
  describe('system settings', () => {
    const settingsService = (tables: Row) =>
      new SystemSettingsService(
        {
          connectionEnabled: true,
          connectIfConfigured: async () => true,
          ...tables,
        } as never,
        tenantContext as never,
      );

    it('stores a value under the current tenant only', async () => {
      const systemSettings = table();

      await settingsService({ systemSettings }).set('min_margin_pct', '25');

      expect(systemSettings.rows).toEqual([
        { tenantId: 'tenant-a', key: 'min_margin_pct', value: '25' },
      ]);
    });

    it('loads the current tenant value into a fresh instance', async () => {
      const systemSettings = table([
        { tenantId: 'tenant-a', key: 'min_margin_pct', value: '25' },
        { tenantId: 'tenant-b', key: 'min_margin_pct', value: '15' },
      ]);
      asTenant('tenant-b');

      const fresh = settingsService({ systemSettings });
      await fresh.onModuleInit();

      expect(fresh.get('min_margin_pct')).toBe('15');
    });

    it('gives a fresh instance the default when only another tenant has a value', async () => {
      const systemSettings = table([
        { tenantId: 'tenant-a', key: 'min_margin_pct', value: '30' },
      ]);
      asTenant('tenant-b');

      const fresh = settingsService({ systemSettings });
      await fresh.onModuleInit();

      expect(fresh.get('min_margin_pct')).toBe('10');
    });
  });

  describe('order margin on a store without margin snapshots', () => {
    const order = (tenantId: string, values: Row) => ({
      id: 'order-shared-id',
      tenantId,
      linkedQuotationJson: null,
      ...values,
    });

    function margins(tables: Row) {
      return new LandedCostService(
        {
          connectionEnabled: true,
          procPurchaseOrder: table(),
          logShipment: table(),
          landedCostEntry: table(),
          ...tables,
        } as never,
        tenantContext as never,
      );
    }

    it('adds up revenue, cost and landed cost from the current tenant documents only', async () => {
      const service = margins({
        salesOrder: table([
          order('tenant-a', {
            orderNo: 'SO-1',
            totalAmount: '10000',
            linesJson: [{ unitCostPrice: '80', quantity: 100 }],
            linkedQuotationJson: { marginPct: 20 },
          }),
          order('tenant-b', {
            orderNo: 'SO-1',
            totalAmount: '9000',
            linesJson: [{ unitCostPrice: '60', quantity: 100 }],
          }),
        ]),
        procPurchaseOrder: table([
          { id: 'po-a', tenantId: 'tenant-a', linkedOrderNo: 'SO-1' },
          { id: 'po-b', tenantId: 'tenant-b', linkedOrderNo: 'SO-1' },
        ]),
        landedCostEntry: table([
          {
            id: 'lc-a',
            tenantId: 'tenant-a',
            linkedEntityType: 'purchase_order',
            linkedEntityId: 'po-a',
            amount: '500',
          },
          {
            id: 'lc-b',
            tenantId: 'tenant-b',
            linkedEntityType: 'purchase_order',
            linkedEntityId: 'po-b',
            amount: '700',
          },
          {
            id: 'lc-foreign',
            tenantId: 'tenant-b',
            linkedEntityType: 'purchase_order',
            linkedEntityId: 'po-a',
            amount: '9999',
          },
        ]),
      });

      await expect(
        service.computeActualMargin('order-shared-id'),
      ).resolves.toMatchObject({
        totalRevenue: 10000,
        totalCost: 8000,
        totalLandedCost: 500,
        plannedMarginPct: 20,
        actualMarginPct: 15,
      });

      asTenant('tenant-b');
      await expect(
        service.computeActualMargin('order-shared-id'),
      ).resolves.toMatchObject({
        totalRevenue: 9000,
        totalCost: 6000,
        totalLandedCost: 700,
      });
    });

    it('returns an empty margin for an order of another tenant', async () => {
      const service = margins({
        salesOrder: table([
          order('tenant-a', {
            orderNo: 'SO-1',
            totalAmount: '10000',
            linesJson: [{ unitCostPrice: '80', quantity: 100 }],
          }),
        ]),
      });
      asTenant('tenant-b');

      await expect(
        service.computeActualMargin('order-shared-id'),
      ).resolves.toEqual({
        plannedMarginPct: null,
        actualMarginPct: null,
        totalRevenue: 0,
        totalCost: 0,
        totalLandedCost: 0,
      });
    });
  });

  describe('pricing rule cache', () => {
    function pricing(rows: Row[]) {
      const prisma = {
        connectionEnabled: true,
        connectIfConfigured: async () => true,
        pricingRule: table(rows),
        pricingRuleChangeLog: table(),
      };
      const settings = new SystemSettingsService(
        prisma as never,
        tenantContext as never,
      );
      return new PricingService(
        prisma as never,
        audit as never,
        settings,
        tenantContext as never,
      );
    }

    it('replaces the cached rules when the next caller is another tenant', async () => {
      const service = pricing([
        pricingRule('rule-a', 'tenant-a'),
        pricingRule('rule-b', 'tenant-b'),
      ]);
      const ruleIds = async () =>
        (await service.getRulesWorkspace()).rules.map((rule) => rule.id);

      await expect(ruleIds()).resolves.toEqual(['rule-a']);
      asTenant('tenant-b');
      await expect(ruleIds()).resolves.toEqual(['rule-b']);
      asTenant('tenant-a');
      await expect(ruleIds()).resolves.toEqual(['rule-a']);
    });

    // These reload by hand, as the old tests did, because update and deactivate do
    // not refresh the cache themselves: without a reload another tenant's request
    // writes through it. Proved on PostgreSQL and reported to the owner.
    it('refuses to deactivate a rule of another tenant after a reload', async () => {
      const service = pricing([pricingRule('rule-a', 'tenant-a')]);
      asTenant('tenant-b');
      await service.onModuleInit();

      await expect(service.deactivateRule('rule-a', 'bob')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('refuses to update a rule of another tenant after a reload', async () => {
      const rows = [pricingRule('rule-a', 'tenant-a')];
      const service = pricing(rows);
      asTenant('tenant-b');
      await service.onModuleInit();

      await expect(
        service.updateRule('rule-a', { ruleValue: '99' }, 'bob'),
      ).rejects.toThrow(NotFoundException);
      expect(rows[0]!.ruleValue).toBe('30');
    });
  });
});
