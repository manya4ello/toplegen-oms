/**
 * Tenant isolation against real PostgreSQL rows, through the real services.
 *
 * Each rule runs twice: with the bare client, so the service's own tenant filter
 * is the only protection and dropping it leaks a row, and behind the production
 * guard proxy. `tenant-guard.pg.spec.ts` proves the guard itself; this file proves
 * the services on the models that had only a hand-written fake before.
 */
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { TenantContextService } from '../common/tenant-context.service';
import { CompaniesService } from '../companies/companies.service';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { LandedCostService } from '../landed-cost/landed-cost.service';
import { PricingService } from '../pricing/pricing.service';
import { SystemSettingsService } from '../settings/system-settings.service';
import { SupportService } from '../support/support.service';

jest.setTimeout(60_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.CROSS_TENANT_ISOLATION_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

const alice = { id: 'user-a', name: 'Alice', role: 'tenant' as const };
const bob = { id: 'user-b', name: 'Bob', role: 'tenant' as const };

describePostgres.each([
  ['the service filter alone', false],
  ['the production tenant guard', true],
])('tenant isolation on PostgreSQL behind %s', (_label, guarded) => {
  const original = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
  };
  const context = new TenantContextService();
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  let base: PrismaService;
  let db: PrismaService;
  let tenantA: string;
  let tenantB: string;

  const as = <T>(tenantId: string, work: () => Promise<T> | T) =>
    context.run(tenantId, async () => work());

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    base = new PrismaService(context);
    await base.connectIfConfigured();
    db = guarded ? wrapPrismaServiceWithTenantGuard(base) : base;
  });

  beforeEach(() => {
    tenantA = `tenant-a-${randomUUID()}`;
    tenantB = `tenant-b-${randomUUID()}`;
  });

  afterAll(async () => {
    await base?.$disconnect();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('support tickets', () => {
    const support = () => new SupportService(db, context);

    it('shows a ticket to its own tenant and hides it from another', async () => {
      const ticket = await support().createTicket(tenantA, alice, {
        subject: 'Private',
      });

      await expect(
        support().getTicket(ticket.id, 'tenant', tenantA),
      ).resolves.toMatchObject({
        ticket: { subject: 'Private' },
      });
      await expect(
        support().getTicket(ticket.id, 'tenant', tenantB),
      ).rejects.toThrow(NotFoundException);
      await expect(
        as(tenantB, () => support().getTicket(ticket.id, 'tenant')),
      ).rejects.toThrow(NotFoundException);
    });

    it('refuses a message from another tenant and stores nothing', async () => {
      const ticket = await support().createTicket(tenantA, alice, {
        subject: 'Private',
      });

      await expect(
        support().addMessage(ticket.id, bob, 'Snooping', false, tenantB),
      ).rejects.toThrow(NotFoundException);
      await expect(
        as(tenantB, () => support().addMessage(ticket.id, bob, 'Snooping')),
      ).rejects.toThrow(NotFoundException);

      await expect(
        base.supportTicketMessage.count({ where: { ticketId: ticket.id } }),
      ).resolves.toBe(0);
    });

    it('lists only the tickets of the requested tenant', async () => {
      const ticket = await support().createTicket(tenantA, alice, {
        subject: 'Private',
      });
      const ids = async (tenantId: string) =>
        (await support().listTickets({ tenantId })).items.map(
          (item) => item.id,
        );

      await expect(ids(tenantA)).resolves.toEqual([ticket.id]);
      await expect(ids(tenantB)).resolves.toEqual([]);
    });
  });

  describe('company activities and channels', () => {
    const companies = () => new CompaniesService(db, audit as never, context);

    async function companyWithHistory(tenantId: string) {
      const company = await base.crmCompany.create({
        data: {
          tenantId,
          legalName: 'Synthetic Ltd',
          displayName: 'Synthetic',
        },
      });
      await base.crmActivity.create({
        data: {
          tenantId,
          companyId: company.id,
          date: new Date(),
          type: 'call',
          title: 'Called client',
          createdBy: 'Alice',
        },
      });
      await base.crmCompanyChannel.create({
        data: {
          tenantId,
          companyId: company.id,
          platform: 'telegram',
          externalId: '123456',
          label: 'Main group',
        },
      });
      return company.id;
    }

    it('shows activities only to the tenant that owns them', async () => {
      const companyId = await companyWithHistory(tenantA);

      const own = await as(tenantA, () =>
        companies().listActivities(companyId),
      );
      const foreign = await as(tenantB, () =>
        companies().listActivities(companyId),
      );

      expect(own.items.map((item) => item.title)).toEqual(['Called client']);
      expect(foreign.items).toEqual([]);
    });

    it('shows channels only to the tenant that owns them', async () => {
      const companyId = await companyWithHistory(tenantA);

      const own = await as(tenantA, () => companies().listChannels(companyId));
      const foreign = await as(tenantB, () =>
        companies().listChannels(companyId),
      );

      expect(own.items.map((item) => item.externalId)).toEqual(['123456']);
      expect(foreign.items).toEqual([]);
    });
  });

  describe('system settings rows', () => {
    const settings = () => new SystemSettingsService(db, context);
    const stored = (tenantId: string) =>
      base.systemSettings.findUnique({
        where: { tenantId_key: { tenantId, key: 'min_margin_pct' } },
      });

    it('writes each tenant its own row without touching another', async () => {
      await as(tenantA, () => settings().set('min_margin_pct', '25'));
      await as(tenantB, () => settings().set('min_margin_pct', '15'));

      await expect(stored(tenantA)).resolves.toMatchObject({ value: '25' });
      await expect(stored(tenantB)).resolves.toMatchObject({ value: '15' });
    });

    it('loads only the current tenant row into a fresh instance', async () => {
      await as(tenantA, () => settings().set('min_margin_pct', '25'));
      await as(tenantB, () => settings().set('min_margin_pct', '15'));
      const tenantC = `tenant-c-${randomUUID()}`;

      const loadedBy = async (tenantId: string) => {
        const fresh = settings();
        await as(tenantId, () => fresh.loadFromDb());
        return as(tenantId, () => fresh.get('min_margin_pct'));
      };

      await expect(loadedBy(tenantB)).resolves.toBe('15');
      await expect(loadedBy(tenantC)).resolves.toBe('10');
    });
  });

  describe('order margin', () => {
    const margins = () =>
      new LandedCostService(
        db,
        context,
        {
          getRateEvidenceForDate: async (
            _from: string,
            _to: string,
            date: string,
          ) => ({ rate: '1', rateDate: date, source: 'identity' }),
        } as never,
        audit as never,
      );

    async function order(tenantId: string) {
      const id = randomUUID();
      await base.salesOrder.create({
        data: {
          id,
          tenantId,
          orderNo: `SO-${id}`,
          status: 'confirmed',
          customerCompanyName: 'Synthetic',
          responsibleUserName: 'Alice',
          currencyCode: 'ILS',
          totalAmount: 'ILS 1000.00',
          promisedDate: '2099-12-31',
          linkedQuotationNo: '',
          linkedRfqNo: '',
          paymentTerms: 'Net 30',
          incoterm: 'DAP',
          balanceSummary: 'Synthetic',
          nextAction: 'Synthetic',
          origin: 'direct',
          sourceType: 'customer_purchase_order',
          sourceReference: 'SYNTHETIC',
          approvalContextJson: {},
          commitmentSnapshotJson: {},
          fulfillmentJson: {},
          linkedQuotationJson: {},
          linkedShipmentsJson: [],
          timelineJson: [],
          linesJson: [
            {
              id: randomUUID(),
              quantity: 2,
              productName: 'Synthetic',
              unitCostPrice: 'ILS 100.00',
            },
          ],
        },
      });
      return id;
    }

    it('computes the margin for the owner and nothing for another tenant', async () => {
      const orderId = await order(tenantA);

      await expect(
        as(tenantA, () => margins().computeActualMargin(orderId)),
      ).resolves.toMatchObject({ totalRevenue: 1000 });
      await expect(
        as(tenantB, () => margins().computeActualMargin(orderId)),
      ).resolves.toEqual({
        plannedMarginPct: null,
        actualMarginPct: null,
        totalRevenue: 0,
        totalCost: 0,
        totalLandedCost: 0,
      });
      await expect(
        base.finMarginSnapshot.findMany({ where: { salesOrderId: orderId } }),
      ).resolves.toEqual([expect.objectContaining({ tenantId: tenantA })]);
    });
  });

  describe('pricing rules', () => {
    const pricing = () =>
      new PricingService(
        db,
        audit as never,
        new SystemSettingsService(db, context),
        context,
      );
    const markup = {
      name: 'Markup',
      scopeType: 'global',
      ruleType: 'markup_pct',
      ruleValue: '30',
    } as never;

    it('follows the tenant through one instance without a manual reload', async () => {
      const service = pricing();
      const rule = await as(tenantA, () => service.createRule(markup, 'alice'));
      const ruleIds = async (tenantId: string) =>
        (await as(tenantId, () => service.getRulesWorkspace())).rules.map(
          (entry) => entry.id,
        );

      await expect(ruleIds(tenantB)).resolves.toEqual([]);
      await expect(ruleIds(tenantA)).resolves.toEqual([rule.id]);
      await expect(
        base.pricingRule.findUnique({ where: { id: rule.id } }),
      ).resolves.toMatchObject({ tenantId: tenantA });
    });

    it('reloads rules by priority, then oldest first', async () => {
      const writer = pricing();
      const create = (priority: number) =>
        as(tenantA, () => writer.createRule({ ...(markup as object), priority } as never, 'alice'));
      const low = await create(1);
      const highNew = await create(9);
      const highOld = await create(9);
      // Stored after its twin but dated before it, so only the date can put it first.
      await base.pricingRule.update({ where: { id: highOld.id }, data: { createdAt: new Date('2020-01-01') } });

      const reloaded = await as(tenantA, () => pricing().getRulesWorkspace());
      expect(reloaded.rules.map((rule) => rule.id)).toEqual([highOld.id, highNew.id, low.id]);
    });

    it('refuses to change a foreign rule once the tenant has loaded its own rules', async () => {
      const service = pricing();
      const rule = await as(tenantA, () => service.createRule(markup, 'alice'));
      await as(tenantB, () => service.getRulesWorkspace());

      await expect(
        as(tenantB, () =>
          service.updateRule(rule.id, { ruleValue: '99' }, 'bob'),
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        as(tenantB, () => service.deactivateRule(rule.id, 'bob')),
      ).rejects.toThrow(NotFoundException);

      const row = await base.pricingRule.findUniqueOrThrow({
        where: { id: rule.id },
      });
      expect(row.ruleValue.toString()).toBe('30');
      expect(row.isActive).toBe(true);
    });
  });
});
