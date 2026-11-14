import { Test, TestingModule } from '@nestjs/testing';
import { AdminDashboardService } from './admin-dashboard.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

// FEAT-091 — aggregator unit tests. Five scenarios per the bug card:
// calm / busy / degraded / new tenant / lifecycle event.
//
// All tests stub Prisma — no DB needed.

interface MockState {
  tenantApplication: { items: Array<{ status: string; createdAt: Date }> };
  supportTicket: {
    items: Array<{
      priority: string;
      assignedToId: string | null;
      status: string;
      createdAt: Date;
    }>;
  };
  tenant: {
    items: Array<{
      id: string;
      name: string;
      slug: string;
      plan: string;
      status: string;
      trialEndsAt: Date;
      createdAt: Date;
      storageUsedBytes?: bigint;
      storageQuotaBytes?: bigint;
    }>;
  };
  authUser: { activeCount: number };
  authAuditEvent: {
    items: Array<{
      id: string;
      tenantId: string;
      actorLogin: string | null;
      actorUserId: string | null;
      action: string;
      entityType: string;
      entityId: string | null;
      entityLabel: string | null;
      createdAt: Date;
    }>;
  };
  tenantLifecycleLog: {
    items: Array<{
      tenantId: string;
      tenantName: string;
      event: string;
      actorEmail: string;
      createdAt: Date;
    }>;
  };
  selectShouldFail: boolean;
}

function makePrisma(
  state: MockState,
): jest.Mocked<unknown> & Record<string, unknown> {
  function inWhere<T>(
    items: T[],
    where: Record<string, unknown> | undefined,
    fields: (i: T) => Record<string, unknown>,
  ): T[] {
    if (!where) return items;
    return items.filter((it) => {
      const f = fields(it);
      for (const [key, cond] of Object.entries(where)) {
        const v = f[key];
        if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
          const c = cond as Record<string, unknown>;
          if ('gte' in c && (v as Date) < (c.gte as Date)) return false;
          if ('lt' in c && !((v as Date) < (c.lt as Date))) return false;
          if ('gt' in c && !((v as Date) > (c.gt as Date))) return false;
          if ('in' in c && !(c.in as unknown[]).includes(v)) return false;
          if (
            'startsWith' in c &&
            !String(v).startsWith(c.startsWith as string)
          )
            return false;
        } else if (cond !== undefined && cond !== v) {
          return false;
        }
      }
      return true;
    });
  }

  return {
    connectionEnabled: true,
    $queryRaw: jest.fn().mockImplementation(() => {
      if (state.selectShouldFail) throw new Error('db down');
      return Promise.resolve([{ ok: 1 }]);
    }),
    tenantApplication: {
      count: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
        Promise.resolve(
          inWhere(state.tenantApplication.items, where, (i) => ({
            status: i.status,
            createdAt: i.createdAt,
          })).length,
        ),
      ),
    },
    supportTicket: {
      count: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
        Promise.resolve(
          inWhere(state.supportTicket.items, where, (i) => ({
            priority: i.priority,
            assignedToId: i.assignedToId,
            status: i.status,
            createdAt: i.createdAt,
          })).length,
        ),
      ),
    },
    tenant: {
      count: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
        Promise.resolve(
          inWhere(state.tenant.items, where, (i) => ({
            status: i.status,
            trialEndsAt: i.trialEndsAt,
            createdAt: i.createdAt,
          })).length,
        ),
      ),
      findMany: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
        Promise.resolve(
          inWhere(state.tenant.items, where, (i) => ({
            id: i.id,
            createdAt: i.createdAt,
          })),
        ),
      ),
      aggregate: jest.fn(() => {
        let used = 0n;
        let quota = 0n;
        for (const t of state.tenant.items) {
          used += t.storageUsedBytes ?? 0n;
          quota += t.storageQuotaBytes ?? 0n;
        }
        return Promise.resolve({
          _sum: { storageUsedBytes: used, storageQuotaBytes: quota },
        });
      }),
    },
    authUser: {
      count: jest.fn(() => Promise.resolve(state.authUser.activeCount)),
    },
    authAuditEvent: {
      count: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
        Promise.resolve(
          inWhere(state.authAuditEvent.items, where, (i) => ({
            createdAt: i.createdAt,
            action: i.action,
          })).length,
        ),
      ),
      findMany: jest.fn(
        ({ where }: { where?: Record<string, unknown> } = {}) => {
          // Special-case: prefix-OR query for recent audit
          if (where && Array.isArray((where as { OR?: unknown[] }).OR)) {
            const ors = (
              where as { OR: Array<{ action?: { startsWith?: string } }> }
            ).OR;
            const filtered = state.authAuditEvent.items.filter((e) =>
              ors.some((o) => e.action.startsWith(o.action?.startsWith ?? '')),
            );
            return Promise.resolve(
              filtered.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
            );
          }
          // FEAT-096 — distinct active users in a time window. Mirrors the
          // service query: createdAt gte/lt + actorUserId not null + distinct.
          const w = where as
            | {
                createdAt?: { gte?: Date; lt?: Date };
                actorUserId?: { not?: unknown };
              }
            | undefined;
          if (w?.createdAt && w.actorUserId && 'not' in w.actorUserId) {
            const inWindow = state.authAuditEvent.items.filter((i) => {
              if (w.createdAt?.gte && i.createdAt < w.createdAt.gte)
                return false;
              if (w.createdAt?.lt && !(i.createdAt < w.createdAt.lt))
                return false;
              return i.actorUserId !== null;
            });
            const seen = new Set<string | null>();
            const unique = inWindow.filter((r) => {
              if (seen.has(r.actorUserId)) return false;
              seen.add(r.actorUserId);
              return true;
            });
            return Promise.resolve(
              unique.map((r) => ({ actorUserId: r.actorUserId })),
            );
          }
          return Promise.resolve([]);
        },
      ),
    },
    tenantLifecycleLog: {
      findMany: jest.fn(({ where }: { where?: Record<string, unknown> } = {}) =>
        Promise.resolve(
          inWhere(state.tenantLifecycleLog.items, where, (i) => ({
            createdAt: i.createdAt,
          })),
        ),
      ),
    },
  };
}

function emptyState(): MockState {
  return {
    tenantApplication: { items: [] },
    supportTicket: { items: [] },
    tenant: { items: [] },
    authUser: { activeCount: 0 },
    authAuditEvent: { items: [] },
    tenantLifecycleLog: { items: [] },
    selectShouldFail: false,
  };
}

describe('AdminDashboardService', () => {
  let service: AdminDashboardService;
  let state: MockState;

  beforeEach(async () => {
    state = emptyState();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminDashboardService,
        { provide: PrismaService, useValue: makePrisma(state) },
        // BUG-131/U2: the service now wraps its platform-wide reads in
        // tenantContext.runUnscoped(); the real (dependency-free) service runs
        // the callback as-is, so the assertions are unchanged.
        TenantContextService,
      ],
    }).compile();
    service = module.get(AdminDashboardService);
  });

  // Platform staff triage is unscoped across tenants on purpose; a tenant's own
  // business audit events must still stay out of the staff view.
  it('filters recentAudit to platform action prefixes only', async () => {
    const now = Date.now();
    state.authAuditEvent.items = [
      {
        id: 'e1',
        tenantId: 'default',
        actorLogin: 'maya',
        actorUserId: 'u1',
        action: 'tenant.freeze',
        entityType: 'tenant',
        entityId: 'beacon',
        entityLabel: 'Beacon Trade SA',
        createdAt: new Date(now - 5 * 3600_000),
      },
      {
        id: 'e2',
        tenantId: 'default',
        actorLogin: 'jonas',
        actorUserId: 'u2',
        action: 'auth.login',
        entityType: 'session',
        entityId: null,
        entityLabel: null,
        createdAt: new Date(now - 6 * 3600_000),
      },
      // Tenant business event — must be filtered out
      {
        id: 'e3',
        tenantId: 't1',
        actorLogin: 'someone',
        actorUserId: 'u3',
        action: 'rfq.create',
        entityType: 'rfq',
        entityId: 'rfq-1',
        entityLabel: 'RFQ-001',
        createdAt: new Date(now - 7 * 3600_000),
      },
    ];

    const triage = await service.getTriage();

    expect(triage.recentAudit).toHaveLength(2);
    expect(triage.recentAudit[0]?.action).toBe('tenant.freeze');
    expect(triage.recentAudit[1]?.action).toBe('auth.login');
    // Verify the tenant business action is NOT included
    expect(
      triage.recentAudit.find((r) => r.action === 'rfq.create'),
    ).toBeUndefined();
  });
});
