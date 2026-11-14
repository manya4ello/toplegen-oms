import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TrialsService } from './trials.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { InventoryService } from '../inventory/inventory.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { DEFAULT_TRIAL_CASES } from './trials.seed';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockTenantContext = { getTenantId: () => 'default' };

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
  trialCase: {
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
    upsert: jest.fn().mockResolvedValue({}),
  },
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockInventory = { createTrialMovement: jest.fn().mockResolvedValue(undefined) };
const mockSalesOrders = {
  // BUG-168: trial→SO now builds the order record, then persists it together
  // with the trial-case write in one transaction (writeSalesOrderTx), and caches
  // it post-commit (addTrialOrderToCache).
  buildTrialOrderRecord: jest.fn((input: { orderId: string; orderNo: string }) => ({
    order: { id: input.orderId, orderNo: input.orderNo, status: 'draft' },
  })),
  allocateSalesOrderNoTx: jest
    .fn()
    .mockResolvedValue(`SO-${new Date().getFullYear()}-0001`),
  writeSalesOrderTx: jest.fn().mockResolvedValue(undefined),
  addTrialOrderToCache: jest.fn().mockResolvedValue(undefined),
};

const actor: AuthUser = {
  id: 'user-1', tenantId: 'test-tenant', login: 'admin', displayName: 'Admin',
  roles: ['system_admin'], permissions: [],
};

function makeCreateInput(overrides: Record<string, unknown> = {}) {
  return {
    clientCompanyId: 'company-1',
    clientCompanyName: 'Acme Corp',
    clientContactName: 'John',
    responsibleUser: 'admin',
    dueAt: new Date(Date.now() + 7 * 86400000).toISOString(),
    items: [
      { productId: 'prod-1', productName: 'Drill X200', quantity: 2, uomCode: 'pcs', unitPrice: '500', currencyCode: 'USD' },
    ],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('TrialsService', () => {
  let service: TrialsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TrialsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: AlertsService, useValue: mockAlerts },
        { provide: InventoryService, useValue: mockInventory },
        { provide: SalesOrdersService, useValue: mockSalesOrders },
        { provide: TenantContextService, useValue: mockTenantContext },
      ],
    }).compile();
    service = module.get<TrialsService>(TrialsService);
    await service.onModuleInit(); // no DB → uses cloneDefaultTrialCases()
  });

  describe('seedIfNeeded', () => {
    it('is tenant-scoped and repeatable under force seed', async () => {
      await service.seedIfNeeded(true);
      await service.seedIfNeeded(true);

      expect(mockPrisma.trialCase.count).toHaveBeenCalledWith({
        where: { tenantId: 'default' },
      });
      expect(mockPrisma.trialCase.upsert).toHaveBeenCalledTimes(
        DEFAULT_TRIAL_CASES.length * 2,
      );
      for (const [args] of mockPrisma.trialCase.upsert.mock.calls) {
        expect(args.create.tenantId).toBe('default');
        expect(args.update.items.upsert).toHaveLength(
          args.create.items.create.length,
        );
      }
    });

    it('refuses a foreign-owned fixed trial ID before writing', async () => {
      mockPrisma.trialCase.findMany.mockResolvedValueOnce([
        {
          id: DEFAULT_TRIAL_CASES[0]!.trialCase.id,
          tenantId: 'foreign-tenant',
        },
      ]);

      await expect(service.seedIfNeeded(true)).rejects.toThrow('foreign-tenant');
      expect(mockPrisma.trialCase.upsert).not.toHaveBeenCalled();
    });
  });

  // ── createTrialCase ─────────────────────────────────────────────────────────

  describe('createTrialCase', () => {
    it('creates a case with status=open and correct caseNo format', async () => {
      const ws = await service.createTrialCase(makeCreateInput(), actor);
      expect(ws.trialCase.status).toBe('open');
      expect(ws.trialCase.caseNo).toMatch(/^TRL-\d{4}-\d{4}$/);
    });

    it('generates unique UUIDs for case and items', async () => {
      const ws = await service.createTrialCase(makeCreateInput(), actor);
      expect(ws.trialCase.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(ws.items[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('creates inventory movement for each item with a productId', async () => {
      await service.createTrialCase(makeCreateInput(), actor);
      expect(mockInventory.createTrialMovement).toHaveBeenCalledTimes(1);
      expect(mockInventory.createTrialMovement).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'trial_out', productId: 'prod-1' }),
      );
    });

    it('skips inventory movement for items without productId', async () => {
      const input = makeCreateInput({
        items: [{ productId: null, productName: 'Unknown', quantity: 1, uomCode: 'pcs' }],
      });
      await service.createTrialCase(input, actor);
      expect(mockInventory.createTrialMovement).not.toHaveBeenCalled();
    });

    it('records audit event', async () => {
      await service.createTrialCase(makeCreateInput(), actor);
      expect(mockAudit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'trial_case.created' }),
      );
    });
  });

  // ── state machine transitions ───────────────────────────────────────────────

  describe('state machine — allowed transitions', () => {
    it('open → awaiting_report via submitReport', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      const ws = await service.submitReport(created.trialCase.id, { reportText: 'Works well' }, actor);
      expect(ws.trialCase.status).toBe('awaiting_report');
    });

    it('awaiting_report → successful via resolveOutcome', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      const ws = await service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor);
      expect(ws.trialCase.status).toBe('successful');
    });

    it('awaiting_report → unsuccessful via resolveOutcome', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'Bad' }, actor);
      const ws = await service.resolveOutcome(created.trialCase.id, { outcome: 'unsuccessful' }, actor);
      expect(ws.trialCase.status).toBe('unsuccessful');
    });

    it('awaiting_report → inconclusive via resolveOutcome', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'Not sure' }, actor);
      const ws = await service.resolveOutcome(created.trialCase.id, { outcome: 'inconclusive' }, actor);
      expect(ws.trialCase.status).toBe('inconclusive');
    });

    it('successful → converted via convertToSale', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      await service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor);
      const ws = await service.convertToSale(created.trialCase.id, actor);
      expect(ws.trialCase.status).toBe('converted');
    });

    it('convertToSale is atomic: a failed trial-case write rolls back the SO and keeps the case retryable (BUG-168)', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      await service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor);

      // BUG-168: the SO write and the trial-case write share ONE transaction.
      // Drive the interactive tx with a fake client whose trial-case write fails
      // once — Prisma would roll the whole tx back, so no orphaned SO is cached
      // and the case stays in its pre-convert state.
      const fakeTx = {
        trialCase: {
          upsert: jest.fn().mockRejectedValueOnce(new Error('db down')),
        },
      };
      mockPrisma.connectionEnabled = true;
      // Pin the cache as already-loaded for this tenant so ensureCache() does NOT
      // try to reload from the (model-less) mock Prisma now that the connection
      // flag is on — the in-memory cache from the setup above is what we test.
      (service as unknown as { cachedTenantId: string }).cachedTenantId =
        mockTenantContext.getTenantId();
      (mockPrisma as unknown as { $transaction: unknown }).$transaction = jest.fn(
        async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeTx),
      );

      await expect(service.convertToSale(created.trialCase.id, actor)).rejects.toThrow('db down');

      expect(mockSalesOrders.allocateSalesOrderNoTx).toHaveBeenCalledWith(
        fakeTx,
      );

      // No orphaned order was cached (post-commit step never ran)...
      expect(mockSalesOrders.addTrialOrderToCache).not.toHaveBeenCalled();
      // ...and the case stayed in its pre-convert state (retryable, not stuck).
      const after = await service.getTrialCaseWorkspace(created.trialCase.id);
      expect(after.trialCase.status).toBe('successful');
      expect(after.trialCase.convertedToOrderId).toBeNull();
      expect(after.trialCase.convertedToOrderNo).toBeNull();

      // Retry now succeeds (the upsert spy only rejected once).
      const retry = await service.convertToSale(created.trialCase.id, actor);
      expect(retry.trialCase.status).toBe('converted');

      expect(mockSalesOrders.allocateSalesOrderNoTx).toHaveBeenCalledTimes(2);

      mockPrisma.connectionEnabled = false;
      delete (mockPrisma as unknown as { $transaction?: unknown }).$transaction;
    });

    it('open → returned via returnFromTrial', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      const ws = await service.returnFromTrial(created.trialCase.id, actor);
      expect(ws.trialCase.status).toBe('returned');
    });

    it('unsuccessful → returned via returnFromTrial', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'Bad' }, actor);
      await service.resolveOutcome(created.trialCase.id, { outcome: 'unsuccessful' }, actor);
      const ws = await service.returnFromTrial(created.trialCase.id, actor);
      expect(ws.trialCase.status).toBe('returned');
    });
  });

  // ── forbidden transitions ───────────────────────────────────────────────────

  describe('state machine — forbidden transitions', () => {
    it('open cannot skip to successful (must go through awaiting_report)', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await expect(
        service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor),
      ).rejects.toThrow(BadRequestException);
    });

    it('converted cannot be re-converted', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      await service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor);
      await service.convertToSale(created.trialCase.id, actor);
      await expect(service.convertToSale(created.trialCase.id, actor)).rejects.toThrow(BadRequestException);
    });

    it('returned case cannot transition further', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.returnFromTrial(created.trialCase.id, actor);
      await expect(service.returnFromTrial(created.trialCase.id, actor)).rejects.toThrow(BadRequestException);
    });

    it('open cannot be directly converted', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await expect(service.convertToSale(created.trialCase.id, actor)).rejects.toThrow(BadRequestException);
    });
  });

  // The four cases above each tried one move. Every status against every target, with the case
  // left unchanged on refusal.
  describe('state machine — every status against every target', () => {
    const ALLOWED: Record<string, string[]> = {
      open: ['awaiting_report', 'returned'],
      awaiting_report: ['successful', 'unsuccessful', 'inconclusive', 'returned'],
      successful: ['converted'],
      unsuccessful: ['returned'],
      inconclusive: ['returned'],
      converted: [],
      returned: [],
    };
    type Step = (id: string) => Promise<unknown>;
    const outcome = (value: 'successful' | 'unsuccessful' | 'inconclusive'): Step => (id) => service.resolveOutcome(id, { outcome: value }, actor);
    const to: Record<string, Step> = {
      awaiting_report: (id) => service.submitReport(id, { reportText: 'Report' }, actor),
      successful: outcome('successful'),
      unsuccessful: outcome('unsuccessful'),
      inconclusive: outcome('inconclusive'),
      converted: (id) => service.convertToSale(id, actor),
      returned: (id) => service.returnFromTrial(id, actor),
    };
    const pathTo: Record<string, string[]> = {
      open: [], awaiting_report: ['awaiting_report'], successful: ['awaiting_report', 'successful'],
      unsuccessful: ['awaiting_report', 'unsuccessful'], inconclusive: ['awaiting_report', 'inconclusive'],
      converted: ['awaiting_report', 'successful', 'converted'], returned: ['returned'],
    };
    const cases = Object.keys(ALLOWED).flatMap((from) => Object.keys(to).map((target) => [from, target] as const));

    it.each(cases)('%s → %s follows the table', async (from, target) => {
      const { trialCase } = await service.createTrialCase(makeCreateInput(), actor);
      for (const step of pathTo[from]!) await to[step]!(trialCase.id);
      expect((await service.getTrialCaseWorkspace(trialCase.id)).trialCase.status).toBe(from);
      if (ALLOWED[from]!.includes(target)) {
        await to[target]!(trialCase.id);
        expect((await service.getTrialCaseWorkspace(trialCase.id)).trialCase.status).toBe(target);
      } else {
        const before = await service.getTrialCaseWorkspace(trialCase.id);
        await expect(to[target]!(trialCase.id)).rejects.toThrow(BadRequestException);
        const after = await service.getTrialCaseWorkspace(trialCase.id);
        expect(after.trialCase.status).toBe(from);
        expect(after.timeline).toEqual(before.timeline);
      }
    });
  });

  // ── convertToSale ───────────────────────────────────────────────────────────

  describe('convertToSale', () => {
    it('builds the trial sales-order record with correct data', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      await service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor);
      await service.convertToSale(created.trialCase.id, actor);
      expect(mockSalesOrders.buildTrialOrderRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          caseNo: created.trialCase.caseNo,
          clientCompanyName: 'Acme Corp',
        }),
      );
      expect(mockSalesOrders.addTrialOrderToCache).toHaveBeenCalled();
    });

    it('sets convertedToOrderNo on the case', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      await service.resolveOutcome(created.trialCase.id, { outcome: 'successful' }, actor);
      const ws = await service.convertToSale(created.trialCase.id, actor);
      expect(ws.trialCase.convertedToOrderNo).toBeTruthy();
    });
  });

  // ── returnFromTrial ─────────────────────────────────────────────────────────

  describe('returnFromTrial', () => {
    it('creates trial_return inventory movements for each item with productId', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      jest.clearAllMocks();
      await service.returnFromTrial(created.trialCase.id, actor);
      expect(mockInventory.createTrialMovement).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'trial_return' }),
      );
    });
  });

  // ── timeline ────────────────────────────────────────────────────────────────

  describe('timeline', () => {
    it('adds an entry on create', async () => {
      const ws = await service.createTrialCase(makeCreateInput(), actor);
      expect(ws.timeline.length).toBeGreaterThan(0);
    });

    it('prepends entries as state changes', async () => {
      const created = await service.createTrialCase(makeCreateInput(), actor);
      const lengthBefore = created.timeline.length;
      const after = await service.submitReport(created.trialCase.id, { reportText: 'OK' }, actor);
      expect(after.timeline.length).toBeGreaterThan(lengthBefore);
      expect(after.timeline[0]?.label).toContain('report');
    });
  });

  // ── listTrialCases / search ─────────────────────────────────────────────────

  describe('listTrialCases', () => {
    it('returns all cases when no query', async () => {
      const all = await service.listTrialCases();
      expect(Array.isArray(all)).toBe(true);
    });

    it('filters by client name (case-insensitive)', async () => {
      await service.createTrialCase(makeCreateInput({ clientCompanyName: 'Unique Corp XYZ' }), actor);
      const results = await service.listTrialCases('unique corp xyz');
      expect(results.some((r) => r.clientCompanyName === 'Unique Corp XYZ')).toBe(true);
    });

    it('returns empty when no match', async () => {
      const results = await service.listTrialCases('__no_match_ever__');
      expect(results).toHaveLength(0);
    });
  });

  // ── not found ───────────────────────────────────────────────────────────────

  describe('not found', () => {
    it('submitReport throws NotFoundException for unknown caseId', async () => {
      await expect(
        service.submitReport('nonexistent', { reportText: 'X' }, actor),
      ).rejects.toThrow(NotFoundException);
    });

    it('resolveOutcome throws NotFoundException for unknown caseId', async () => {
      await expect(
        service.resolveOutcome('nonexistent', { outcome: 'successful' }, actor),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
