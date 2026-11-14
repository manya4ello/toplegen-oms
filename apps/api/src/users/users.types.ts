import { AuthUser, PermissionCode } from '../auth/auth.types';

export interface ManagedUserSummary extends AuthUser {
  email: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  hasInvitePending?: boolean;
  outOfOffice?: boolean;
  outOfOfficeFrom?: string | null;
  outOfOfficeTo?: string | null;
  substituteUserId?: string | null;
  substituteUserName?: string | null;
}

export interface AuditEventItem {
  id: string;
  tenantId: string;
  actorUserId: string | null;
  actorLogin: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface UserWorkspace {
  user: ManagedUserSummary;
  auditTrail: AuditEventItem[];
}

export interface RoleCatalogItem {
  code: string;
  displayName: string;
  description: string;
  permissions: PermissionCode[];
  isSystem: boolean;
  assignedUsersCount: number;
}

export interface RoleWorkspace {
  role: RoleCatalogItem;
  availablePermissions: PermissionCode[];
  assignedUsers: ManagedUserSummary[];
  auditTrail: AuditEventItem[];
}

export interface CreateUserRequest {
  login: string;
  email?: string | null;
  displayName: string;
  password: string;
  roles: string[];
}

export interface UpdateUserRolesRequest {
  roles: string[];
}

export interface UpdateRolePermissionsRequest {
  permissions: PermissionCode[];
}

export interface SetUserActiveRequest {
  isActive: boolean;
}

export interface UpdateMyProfileRequest {
  displayName?: string;
  avatarUrl?: string | null;
  position?: string | null;
  outOfOffice?: boolean;
  outOfOfficeFrom?: string | null;
  outOfOfficeTo?: string | null;
  substituteUserId?: string | null;
}

export interface InviteUserRequest {
  email: string;
  displayName?: string;
  roles: string[];
}

export interface AcceptInviteRequest {
  login: string;
  password: string;
  displayName?: string;
}

export interface InviteInfoResponse {
  email: string;
  displayName: string;
  tenantName: string;
}

export interface AuditEventRecordInput {
  actorUserId?: string | null;
  actorLogin?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  entityLabel?: string | null;
  detail?: Record<string, unknown> | null;
}

export function toManagedUserSummary(input: {
  id: string;
  tenantId?: string;
  login: string;
  email?: string | null;
  displayName: string;
  roles: string[];
  permissions: PermissionCode[];
  isActive: boolean;
  lastLoginAt?: string | null;
  hasInvitePending?: boolean;
}): ManagedUserSummary {
  return {
    id: input.id,
    tenantId: input.tenantId ?? 'default',
    login: input.login,
    email: input.email ?? null,
    displayName: input.displayName,
    roles: [...input.roles],
    permissions: [...input.permissions],
    isActive: input.isActive,
    lastLoginAt: input.lastLoginAt ?? null,
    hasInvitePending: input.hasInvitePending ?? false,
  };
}
