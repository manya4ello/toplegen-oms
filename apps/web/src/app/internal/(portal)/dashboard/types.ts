// Triage payload shape — kept in sync with apps/api/src/admin/admin-dashboard.service.ts.
// We intentionally duplicate the type here instead of importing from `@oms/api`
// (no shared package contract yet — Phase 1.5 candidate).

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
  delta: number;
  deltaPct: number | null;
}

export interface TriageKpis {
  tenants: TriageKpi;
  activeUsers: TriageKpi;
  audit24h: TriageKpi;
  newApplications24h: TriageKpi;
  openTickets: TriageKpi;
}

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
