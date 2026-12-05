import { createHash, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { AuthUser, PermissionCode, PrincipalType } from './auth.types';

export interface AuthRoleRecord {
  code: string;
  displayName: string;
  description: string;
  permissions: PermissionCode[];
  isSystem: boolean;
  tenantId?: string;
}

/** The only role a service account holds; it cannot be assigned to a person or edited. */
export const SERVICE_AGENT_ROLE = 'service_agent';

export const DEFAULT_ROLE_CATALOG: AuthRoleRecord[] = [
  {
    code: 'director',
    displayName: 'General Manager',
    description:
      'Full commercial and oversight access. Assigns clients to managers, global visibility.',
    permissions: [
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
      'inventory.read',
      'inventory.write',
      'inventory.dispose_quarantine',
      'balances.read',
      'balances.write',
      'ai.use',
      'trial.read',
      'shipment.authorize_release',
      'trial.write',
      'claim.read',
      'claim.write',
      'users.read',
      'settings.manage',
      'compliance.manage',
      'price_list.import',
      'pricing.manage',
      'pricing.cost.read',
      'pricing.margin.read',
      'pricing.supplier_terms.read',
      'landed_cost.manage',
      'email.send',
      'email.connections.personal.manage',
      'email.connections.organization.manage',
      'communication.send',
      'communication.approve',
    ],
    isSystem: true,
  },
  {
    code: 'commercial_director',
    displayName: 'Commercial Director',
    description:
      'Owns sales flow visibility, quotations, and commercial performance.',
    permissions: [
      'dashboard.read',
      'tasks.read',
      'tasks.write',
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
      'inventory.read',
      'balances.read',
      'balances.write',
      'ai.use',
      'trial.read',
      'trial.write',
      'claim.read',
      'claim.write',
      'price_list.import',
      'pricing.manage',
      'pricing.cost.read',
      'pricing.margin.read',
      'pricing.supplier_terms.read',
      'landed_cost.manage',
      'email.send',
      'email.connections.personal.manage',
      'communication.send',
      'communication.approve',
      'compliance.manage',
    ],
    isSystem: true,
  },
  {
    code: 'sales_manager',
    displayName: 'Sales Manager',
    description: 'Works customer intake, RFQs, quotations, and sales orders.',
    permissions: [
      'dashboard.read',
      'tasks.read',
      'tasks.write',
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
      'sales_order.read',
      'sales_order.manage',
      'inventory.read',
      'ai.use',
      'trial.read',
      'trial.write',
      'claim.read',
      'claim.write',
      'email.send',
      'email.connections.personal.manage',
      'communication.send',
      'pricing.margin.read',
    ],
    isSystem: true,
  },
  {
    code: 'purchaser',
    displayName: 'Purchaser',
    description:
      'Handles sourcing, supplier communications, and purchase execution.',
    permissions: [
      'dashboard.read',
      'tasks.read',
      'tasks.write',
      'companies.read',
      'companies.write',
      'products.read',
      'products.write',
      'inbox.read',
      'inbox.write',
      'rfq.read',
      'rfq.write',
      'sales_order.read',
      'purchase_order.read',
      'purchase_order.write',
      'shipment.read',
      'shipment.write',
      'inventory.read',
      'inventory.write',
      'ai.use',
      'claim.read',
      'claim.write',
      'price_list.import',
      'landed_cost.manage',
      'pricing.cost.read',
      'pricing.supplier_terms.read',
      'email.send',
      'email.connections.personal.manage',
      'communication.send',
    ],
    isSystem: true,
  },
  {
    code: 'logistician',
    displayName: 'Logistician',
    description:
      'Owns shipment flow, receiving visibility, and inventory movement context.',
    permissions: [
      'dashboard.read',
      'tasks.read',
      'tasks.write',
      'inbox.read',
      'inbox.write',
      'shipment.read',
      'shipment.write',
      'inventory.read',
      'inventory.write',
      'ai.use',
      'claim.read',
      'email.connections.personal.manage',
      'communication.send',
    ],
    isSystem: true,
  },
  {
    code: 'accountant',
    displayName: 'Accountant',
    description:
      'Tracks balances, inventory-linked financial context, and exceptions.',
    permissions: [
      'dashboard.read',
      'tasks.read',
      'tasks.write',
      'inventory.read',
      'balances.read',
      'balances.write',
      'ai.use',
      'pricing.cost.read',
      'pricing.margin.read',
    ],
    isSystem: true,
  },
  {
    code: 'technologist',
    displayName: 'Technologist',
    description:
      'Works on products and inventory context with limited operational reach.',
    permissions: [
      'dashboard.read',
      'tasks.read',
      'tasks.write',
      'products.read',
      'products.write',
      'inventory.read',
      'ai.use',
    ],
    isSystem: true,
  },
  {
    code: 'system_admin',
    displayName: 'System Administrator',
    description:
      'Administers users, access, and broad cross-module visibility.',
    permissions: [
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
      'inventory.read',
      'inventory.write',
      'inventory.dispose_quarantine',
      'balances.read',
      'balances.write',
      'ai.use',
      'users.read',
      'shipment.authorize_release',
      'users.manage',
      'trial.read',
      'trial.write',
      'claim.read',
      'claim.write',
      'admin.write',
      'settings.manage',
      'compliance.manage',
      'price_list.import',
      'pricing.manage',
      'pricing.cost.read',
      'pricing.margin.read',
      'pricing.supplier_terms.read',
      'landed_cost.manage',
      'email.send',
      'email.connections.personal.manage',
      'email.connections.organization.manage',
      'communication.send',
      'communication.approve',
    ],
    isSystem: true,
  },
  {
    code: SERVICE_AGENT_ROLE,
    displayName: 'Service Agent',
    description:
      'External agent account. Reads companies, products, RFQs, quotations, orders, and purchase orders and shipments without buying data; creates tasks and drafts. Limited to routes marked for service accounts.',
    permissions: [
      'tasks.read',
      'tasks.write',
      'companies.read',
      'products.read',
      'rfq.read',
      'rfq.write',
      'quotation.read',
      'quotation.manage',
      'sales_order.read',
      'purchase_order.read',
      'shipment.read',
    ],
    isSystem: true,
  },
  {
    code: 'customer_viewer',
    displayName: 'Customer (read-only)',
    description: 'External customer portal access — view only.',
    permissions: ['portal.view'],
    isSystem: false,
  },
  {
    code: 'customer_manager',
    displayName: 'Customer Manager',
    description: 'External customer portal access — can view and create RFQs.',
    permissions: ['portal.view', 'portal.rfq_create'],
    isSystem: false,
  },
];

export interface AuthSeedUserRecord {
  id: string;
  tenantId?: string;
  login: string;
  email?: string;
  displayName: string;
  avatarUrl?: string | null;
  position?: string | null;
  passwordHash: string;
  roles: string[];
  permissions: PermissionCode[];
  principalType?: PrincipalType;
  isActive: boolean;
  authorizationEpoch?: number;
  lastLoginAt?: string | null;
  portalCompanyId?: string | null;
  portalRole?: string | null;
  /** True when an invite token exists and user has never logged in */
  hasInvitePending?: boolean;
  outOfOffice?: boolean;
  outOfOfficeFrom?: string | null;
  outOfOfficeTo?: string | null;
  substituteUserId?: string | null;
  substituteUserName?: string | null;
}

export function cloneDefaultAuthRoles(): AuthRoleRecord[] {
  return DEFAULT_ROLE_CATALOG.map((role) => ({
    ...role,
    permissions: [...role.permissions],
  }));
}

export function resolvePermissions(
  roles: string[],
  roleCatalog: AuthRoleRecord[],
): PermissionCode[] {
  const catalogMap = new Map(
    roleCatalog.map((role) => [role.code, role.permissions] as const),
  );

  return Array.from(
    new Set<PermissionCode>(
      roles.flatMap((role) => catalogMap.get(role) ?? []),
    ),
  );
}

export function areKnownRoles(
  roles: string[],
  roleCatalog: AuthRoleRecord[],
): boolean {
  const knownRoles = new Set(roleCatalog.map((role) => role.code));

  return roles.every((role) => knownRoles.has(role));
}

/** Hash a new password with bcrypt (rounds=12). */
export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 12);
}

/**
 * Verify a password against a stored hash.
 * Supports both bcrypt ($2b$) hashes and legacy SHA-256 hashes
 * so existing users can log in and have their hash silently upgraded.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (storedHash.startsWith('$2b$') || storedHash.startsWith('$2a$')) {
    return bcrypt.compareSync(password, storedHash);
  }
  // Legacy SHA-256 path — used only during migration window
  return (
    createHash('sha256').update(password, 'utf8').digest('hex') === storedHash
  );
}

export function buildBootstrapAuthUser(
  roleCatalog = cloneDefaultAuthRoles(),
): AuthSeedUserRecord {
  const roles = (process.env.AUTH_BOOTSTRAP_ROLES ?? 'system_admin')
    .split(',')
    .map((role) => role.trim())
    .filter(Boolean);

  return {
    id: randomUUID(),
    login: process.env.AUTH_BOOTSTRAP_LOGIN ?? 'admin',
    email: process.env.AUTH_BOOTSTRAP_EMAIL?.trim() || undefined,
    displayName: process.env.AUTH_BOOTSTRAP_NAME ?? 'Toplegen Administrator',
    passwordHash: hashPassword(
      process.env.AUTH_BOOTSTRAP_PASSWORD ?? 'admin123',
    ),
    roles,
    permissions: resolvePermissions(roles, roleCatalog),
    isActive: true,
  };
}

export function cloneDefaultAuthUsers(
  roleCatalog = cloneDefaultAuthRoles(),
): AuthSeedUserRecord[] {
  return [buildBootstrapAuthUser(roleCatalog)];
}

export function toAuthUser(record: AuthSeedUserRecord): AuthUser {
  return {
    id: record.id,
    tenantId: record.tenantId ?? 'default',
    login: record.login,
    displayName: record.displayName,
    avatarUrl: record.avatarUrl ?? null,
    position: record.position ?? null,
    roles: [...record.roles],
    permissions: [...record.permissions],
    principalType: record.principalType ?? 'human',
    portalCompanyId: record.portalCompanyId ?? null,
    portalRole: record.portalRole ?? null,
  };
}
