import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

// FEAT-091 — aggregator for the internal Dashboard "triage" view.
// Returns one payload covering: action chips (urgent items), system health,
// KPI grid with deltas vs the previous 24h window, tenant lifecycle pulse,
// and the latest 5 platform-level audit events.
//
// All counts are global (intentionally — internal portal is platform-wide,
// guarded by InternalAuthGuard at the controller level).

export type LifecycleEvent =
  | 'registered'
  | 'frozen'
  | 'reactivated'
  | 'deleted_permanent'
  | 'trial_expired'
  | 'plan_changed';

export interface TriageActions {
  pendingApplications: number;
  unassignedUrgentTickets: number;
  trialExpiringIn7d: number;
}

export interface TriageSystem {
  dbStatus: 'ok' | 'degraded';
  dbP95Ms: number | null;
  lastDeployAt: string | null;
  uptimeSeconds: number;
}

export interface TriageKpi {
  value: number;
  /** Delta vs the previous comparable window (e.g. last 24h vs prev 24h). */
  delta: number;
  /** Percentage change vs prev window — `null` when the prev value was 0. */
  deltaPct: number | null;
}

export interface TriageKpis {
  tenants: TriageKpi;
  activeUsers: TriageKpi;
  audit24h: TriageKpi;
  newApplications24h: TriageKpi;
  openTickets: TriageKpi;
}

// FEAT-097 — platform-wide storage usage. `null` when no tenant has a quota set
// (sum of quotas is 0), so the UI can hide the tile rather than divide by zero.
export interface TriageStorage {
  usedBytes: number;
  quotaBytes: number;
  percentUsed: number;
}

export interface PulseItem {
  tenantId: string;
  tenantName: string;
  tenantSlug: string | null;
  event: LifecycleEvent;
  detail: string;
  at: string;
}

export interface RecentAuditItem {
  id: string;
  actorLogin: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  tenantId: string;
  tenantName: string | null;
  createdAt: string;
}

export interface TriageResponse {
  actions: TriageActions;
  system: TriageSystem;
  kpis: TriageKpis;
  storage: TriageStorage | null;
  lifecyclePulse: PulseItem[];
  recentAudit: RecentAuditItem[];
}

const TICKET_OPEN_STATUSES = ['new', 'in_progress', 'pending'];
const PLATFORM_ACTION_PREFIXES = [
  'auth.',
  'user.',
  'tenant.',
  'admin.',
  'internal.',
  'settings.',
];

@Injectable()
export class AdminDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async getTriage(): Promise<TriageResponse> {
    const now = new Date();
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const since48h = new Date(now.getTime() - 48 * 60 * 60 * 1000);
    const inNext7d = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    // BUG-131/U2: the internal triage dashboard aggregates PLATFORM-WIDE across
    // every tenant (KPIs, lifecycle pulse, recent audit). Run unscoped so the
    // future global tenant-guard never narrows it to the request's (first-tenant)
    // context. No-op while the guard is off.
    const [actions, system, kpis, storage, lifecyclePulse, recentAudit] =
      await this.tenantContext.runUnscoped(() =>
        Promise.all([
          this.getActions(now, inNext7d),
          this.getSystem(),
          this.getKpis(since24h, since48h),
          this.getStorage(),
          this.getLifecyclePulse(since24h),
          this.getRecentAudit(),
        ]),
      );

    return { actions, system, kpis, storage, lifecyclePulse, recentAudit };
  }

  /** Re-run the system check; used by the "Retry checks" button on degraded. */
  async retryChecks(): Promise<TriageSystem> {
    return this.tenantContext.runUnscoped(() => this.getSystem());
  }

  // ── Actions ──────────────────────────────────────────────────────────────

  private async getActions(now: Date, inNext7d: Date): Promise<TriageActions> {
    const [pendingApplications, unassignedUrgentTickets, trialExpiringIn7d] =
      await Promise.all([
        this.prisma.tenantApplication
          .count({ where: { status: 'pending' } })
          .catch(() => 0),
        this.prisma.supportTicket
          .count({
            where: {
              priority: 'urgent',
              assignedToId: null,
              status: { in: TICKET_OPEN_STATUSES },
            },
          })
          .catch(() => 0),
        this.prisma.tenant
          .count({
            where: {
              status: 'trial_active',
              trialEndsAt: { gt: now, lt: inNext7d },
            },
          })
          .catch(() => 0),
      ]);

    return { pendingApplications, unassignedUrgentTickets, trialExpiringIn7d };
  }

  // ── System ───────────────────────────────────────────────────────────────

  private async getSystem(): Promise<TriageSystem> {
    const dbP95Ms = await this.measureDbP95();
    const dbStatus: 'ok' | 'degraded' = dbP95Ms == null ? 'degraded' : 'ok';

    return {
      dbStatus,
      dbP95Ms,
      lastDeployAt: process.env.DEPLOY_TIMESTAMP ?? null,
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  /** Run 5 SELECT 1 round-trips, return the median in ms. `null` if any fail. */
  private async measureDbP95(): Promise<number | null> {
    if (!this.prisma.connectionEnabled) return null;
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      try {
        await this.prisma.$queryRaw`SELECT 1`;
      } catch {
        return null;
      }
      samples.push(Date.now() - t0);
    }
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length / 2)] ?? null;
  }

  // ── KPIs ────────────────────────────────────────────────────────────────

  private async getKpis(since24h: Date, since48h: Date): Promise<TriageKpis> {
    const now = new Date();
    const [
      tenantsTotal,
      tenantsNew24h,
      tenantsNewPrev,
      activeUsersTotal,
      logins24h,
      loginsPrev,
      audit24h,
      auditPrev,
      apps24h,
      appsPrev,
      openTicketsTotal,
      ticketsCreated24h,
      ticketsCreatedPrev,
    ] = await Promise.all([
      this.prisma.tenant.count().catch(() => 0),
      this.prisma.tenant
        .count({ where: { createdAt: { gte: since24h } } })
        .catch(() => 0),
      this.prisma.tenant
        .count({ where: { createdAt: { gte: since48h, lt: since24h } } })
        .catch(() => 0),
      this.prisma.authUser.count({ where: { isActive: true } }).catch(() => 0),
      this.distinctActiveUserCount(since24h, now),
      this.distinctActiveUserCount(since48h, since24h),
      this.prisma.authAuditEvent
        .count({ where: { createdAt: { gte: since24h } } })
        .catch(() => 0),
      this.prisma.authAuditEvent
        .count({ where: { createdAt: { gte: since48h, lt: since24h } } })
        .catch(() => 0),
      this.prisma.tenantApplication
        .count({ where: { createdAt: { gte: since24h } } })
        .catch(() => 0),
      this.prisma.tenantApplication
        .count({ where: { createdAt: { gte: since48h, lt: since24h } } })
        .catch(() => 0),
      this.prisma.supportTicket
        .count({ where: { status: { in: TICKET_OPEN_STATUSES } } })
        .catch(() => 0),
      this.prisma.supportTicket
        .count({ where: { createdAt: { gte: since24h } } })
        .catch(() => 0),
      this.prisma.supportTicket
        .count({ where: { createdAt: { gte: since48h, lt: since24h } } })
        .catch(() => 0),
    ]);

    return {
      tenants: kpi(tenantsTotal, tenantsNew24h, tenantsNewPrev),
      activeUsers: kpi(activeUsersTotal, logins24h, loginsPrev),
      audit24h: kpi(audit24h, audit24h, auditPrev),
      newApplications24h: kpi(apps24h, apps24h, appsPrev),
      openTickets: kpi(openTicketsTotal, ticketsCreated24h, ticketsCreatedPrev),
    };
  }

  // FEAT-096 — Active users (24h) = distinct users with ANY audit-logged action
  // in the window, not just `auth.login`. Closer to "user did something" than
  // "user logged in within the window" — captures already-authenticated sessions
  // that perform business actions without a fresh login event.
  private async distinctActiveUserCount(from: Date, to: Date): Promise<number> {
    if (!this.prisma.connectionEnabled) return 0;
    try {
      const rows = await this.prisma.authAuditEvent.findMany({
        where: {
          createdAt: { gte: from, lt: to },
          actorUserId: { not: null },
        },
        select: { actorUserId: true },
        distinct: ['actorUserId'],
      });
      return rows.length;
    } catch {
      return 0;
    }
  }

  // ── Storage ─────────────────────────────────────────────────────────────

  // FEAT-097 — platform-wide storage rollup. Sums BigInt columns and divides;
  // returns null when no quota is configured anywhere so the UI hides the tile.
  private async getStorage(): Promise<TriageStorage | null> {
    if (!this.prisma.connectionEnabled) return null;
    try {
      const agg = await this.prisma.tenant.aggregate({
        _sum: { storageUsedBytes: true, storageQuotaBytes: true },
      });
      const usedBytes = Number(agg._sum.storageUsedBytes ?? 0n);
      const quotaBytes = Number(agg._sum.storageQuotaBytes ?? 0n);
      if (quotaBytes === 0) return null;
      const percentUsed = Math.round((usedBytes / quotaBytes) * 100);
      return { usedBytes, quotaBytes, percentUsed };
    } catch {
      return null;
    }
  }

  // ── Lifecycle pulse ──────────────────────────────────────────────────────

  private async getLifecyclePulse(since24h: Date): Promise<PulseItem[]> {
    if (!this.prisma.connectionEnabled) return [];

    const [logs, newTenants] = await Promise.all([
      this.prisma.tenantLifecycleLog
        .findMany({
          where: { createdAt: { gte: since24h } },
          orderBy: { createdAt: 'desc' },
          take: 20,
        })
        .catch(() => []),
      this.prisma.tenant
        .findMany({
          where: { createdAt: { gte: since24h } },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            name: true,
            slug: true,
            createdAt: true,
            plan: true,
          },
          take: 20,
        })
        .catch(() => []),
    ]);

    const slugByTenantId = new Map<string, string>();
    for (const t of newTenants) slugByTenantId.set(t.id, t.slug);

    const merged: PulseItem[] = [
      ...logs.map((log) => ({
        tenantId: log.tenantId,
        tenantName: log.tenantName,
        tenantSlug: slugByTenantId.get(log.tenantId) ?? null,
        event: normalizeLifecycleEvent(log.event),
        detail: detailForLifecycleEvent(log.event, log.actorEmail),
        at: log.createdAt.toISOString(),
      })),
      ...newTenants.map((t) => ({
        tenantId: t.id,
        tenantName: t.name,
        tenantSlug: t.slug,
        event: 'registered' as LifecycleEvent,
        detail: `new sign-up · ${t.plan}`,
        at: t.createdAt.toISOString(),
      })),
    ];

    merged.sort((a, b) => (a.at < b.at ? 1 : -1));
    return merged.slice(0, 10);
  }

  // ── Recent audit ─────────────────────────────────────────────────────────

  private async getRecentAudit(): Promise<RecentAuditItem[]> {
    if (!this.prisma.connectionEnabled) return [];

    // Pull more than 5 since we filter by action prefix client-side.
    const events = await this.prisma.authAuditEvent
      .findMany({
        where: {
          OR: PLATFORM_ACTION_PREFIXES.map((prefix) => ({
            action: { startsWith: prefix },
          })),
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      })
      .catch(() => []);

    if (events.length === 0) return [];

    const tenantIds = Array.from(new Set(events.map((e) => e.tenantId)));
    const tenants = await this.prisma.tenant
      .findMany({
        where: { id: { in: tenantIds } },
        select: { id: true, name: true },
      })
      .catch(() => [] as Array<{ id: string; name: string }>);
    const nameById = new Map(tenants.map((t) => [t.id, t.name]));

    return events.slice(0, 5).map((e) => ({
      id: e.id,
      actorLogin: e.actorLogin,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      entityLabel: e.entityLabel,
      tenantId: e.tenantId,
      tenantName:
        nameById.get(e.tenantId) ??
        (e.tenantId === 'default' ? 'Default' : null),
      createdAt: e.createdAt.toISOString(),
    }));
  }
}

// ── helpers ────────────────────────────────────────────────────────────────

function kpi(value: number, current: number, previous: number): TriageKpi {
  const delta = current - previous;
  const deltaPct =
    previous === 0 ? null : Math.round(((current - previous) / previous) * 100);
  return { value, delta, deltaPct };
}

function normalizeLifecycleEvent(raw: string): LifecycleEvent {
  if (raw === 'frozen' || raw === 'reactivated' || raw === 'deleted_permanent')
    return raw;
  if (raw === 'trial_expired' || raw === 'plan_changed') return raw;
  return 'plan_changed';
}

function detailForLifecycleEvent(event: string, actorEmail: string): string {
  switch (event) {
    case 'frozen':
      return `frozen by ${actorEmail}`;
    case 'reactivated':
      return `reactivated by ${actorEmail}`;
    case 'deleted_permanent':
      return `permanently deleted by ${actorEmail}`;
    case 'trial_expired':
      return 'trial expired';
    case 'plan_changed':
      return `plan changed by ${actorEmail}`;
    default:
      return `${event} by ${actorEmail}`;
  }
}
