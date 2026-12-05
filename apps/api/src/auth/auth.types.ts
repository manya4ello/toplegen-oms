export const ALL_PERMISSION_CODES = [
  'users.read',
  'users.manage',
  'dashboard.read',
  'tasks.read',
  'tasks.write',
  'tasks.oversee',
  'settings.read',
  'companies.read',
  'companies.write',
  'products.read',
  'products.write',
  'inbox.read',
  'inbox.write',
  'rfq.read',
  'rfq.write',
  'quotation.read',
  'quotation.manage',
  'quotation.approve',
  'sales_order.read',
  'sales_order.manage',
  'sales_order.approve',
  'purchase_order.read',
  'purchase_order.write',
  'shipment.read',
  'shipment.write',
  'shipment.authorize_release',
  'inventory.read',
  'inventory.write',
  'inventory.dispose_quarantine',
  'balances.read',
  'balances.write',
  'ai.use',
  'trial.read',
  'trial.write',
  'claim.read',
  'claim.write',
  'settings.manage',
  'compliance.manage',
  'price_list.import',
  'pricing.manage',
  'pricing.cost.read',
  'pricing.margin.read',
  'pricing.supplier_terms.read',
  'admin.write',
  'landed_cost.manage',
  'email.send',
  'email.connections.personal.manage',
  'email.connections.organization.manage',
  'communication.send',
  'communication.approve',
  'portal.view',
  'portal.rfq_create',
] as const;

export type PermissionCode = (typeof ALL_PERMISSION_CODES)[number];

/**
 * human   — a person: signs in with a password or OAuth.
 * ai      — Toplegen's internal AI employee: never authenticates from outside.
 * service — an external system account: no password, no session, no OAuth;
 *           authenticates only with an API token an administrator issued, and
 *           may call only read routes plus routes marked @AllowServicePrincipal.
 */
export type PrincipalType = 'human' | 'ai' | 'service';

export function normalizePrincipalType(value: unknown): PrincipalType {
  return value === 'ai' || value === 'service' ? value : 'human';
}

/** Fails closed: every interactive or person-only path checks this, not "not ai". */
export function isHumanPrincipal(value: unknown): boolean {
  return normalizePrincipalType(value) === 'human';
}

export interface AuthUser {
  id: string;
  tenantId: string;
  login: string;
  displayName: string;
  avatarUrl?: string | null;
  position?: string | null;
  roles: string[];
  permissions: PermissionCode[];
  principalType?: PrincipalType;
  companyId?: string | null;
  portalCompanyId?: string | null;
  portalRole?: string | null;
}

/** Internal signed-session principal. Never serialize this shape as a user DTO. */
export interface SessionBoundAuthUser extends AuthUser {
  sessionId: string;
  authorizationEpoch: number;
}

export interface LoginRequest {
  login: string;
  password: string;
  recoveryGrant?: string;
  tenantId?: string;
  tenantSlug?: string;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
  pendingLegalAcceptances?: string[];
  /** Tenant slug — used by the web app to detect subdomain mismatch and
   *  redirect via /api/session/claim when the user logs in on the apex
   *  domain (or the wrong subdomain). */
  tenantSlug?: string;
  /** One-time claim code paired with `token` — same TTL/single-use rules
   *  as the registration flow (see ClaimCodeService). Always issued; the
   *  web layer decides whether to use it. */
  claimCode?: string;
}
