import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  burnLoginRecoveryGrant,
  createLoginRecoveryGrant,
  recoveryMatches,
} from './login-recovery';
import {
  TOKEN_TTL_SECONDS,
  sessionRenewal,
  signToken,
  verifyToken,
} from './auth.token';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser as PersistedIdentityUser } from '@prisma/client';
import { authConfirmedIdentifierMatches, findAuthUsersByConfirmedIdentifier, findAuthUsersByPasswordIdentifier, normalizeAuthIdentifier, rethrowIdentityConflict } from './auth-identity-boundary';
import { ClaimCodeService } from './claim-code.service';
import { LoginLockoutService } from './login-lockout.service';
import { verifyLoginPassword } from './login-password-verification';
import {
  ALL_PERMISSION_CODES,
  AuthUser,
  LoginRequest,
  LoginResponse,
  PermissionCode,
  SessionBoundAuthUser,
  isHumanPrincipal,
  normalizePrincipalType,
} from './auth.types';
import type { RegisterRequest } from '../tenants/tenants.types';
import { TenantsService } from '../tenants/tenants.service';
import { revokeUserApiCredentials } from './revoke-user-api-credentials';
import {
  areKnownRoles,
  AuthRoleRecord,
  AuthSeedUserRecord,
  cloneDefaultAuthRoles,
  cloneDefaultAuthUsers,
  hashPassword,
  verifyPassword,
  resolvePermissions,
  toAuthUser,
  SERVICE_AGENT_ROLE,
} from './auth.seed';
import {
  AcceptInviteRequest,
  CreateUserRequest,
  InviteInfoResponse,
  InviteUserRequest,
  ManagedUserSummary,
  RoleCatalogItem,
  RoleWorkspace,
  SetUserActiveRequest,
  UpdateRolePermissionsRequest,
  UpdateUserRolesRequest,
  UserWorkspace,
  toManagedUserSummary,
} from '../users/users.types';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { SingleCompanyBootstrapService } from '../tenants/single-company-bootstrap.service';
import { assertNewPassword } from './password-policy';
import {
  ApiTokenAuthContext,
  ApiTokenSummary,
  CreateApiTokenRequest,
  CreateApiTokenResponse,
} from './api-token.types';
import {
  USER_OFFBOARDING_PORT,
  type UserOffboardingPort,
} from './user-offboarding.port';
import { assertCurrentHumanSession, lockAuthUserActorFence } from './auth-user-fence';
import type { RequestAuthContext } from '../common/request-context.service';
import { findMcpAccessGrant } from './mcp-oauth-grant';
import {
  MCP_ACCESS_TOKEN_PREFIX,
} from './mcp-oauth.constants';

const API_TOKEN_PREFIX = 'tpl_pat_';
const API_TOKEN_DEFAULT_EXPIRY_DAYS = 180;
const API_TOKEN_MAX_EXPIRY_DAYS = 365;
const API_TOKEN_LAST_USED_FLUSH_MS = 60_000;
const API_TOKEN_RATE_LIMIT_WINDOW_MS = 60_000;
const API_TOKEN_RATE_LIMIT_MAX = 600;
const TRANSACTIONAL_EMAIL_TIMEOUT_MS = 2500;

function hasPermissionRevocation(
  current: readonly PermissionCode[],
  next: readonly PermissionCode[],
): boolean {
  const nextPermissions = new Set(next);
  return current.some((permission) => !nextPermissions.has(permission));
}

const unavailableUserOffboarding: UserOffboardingPort = {
  offboardAuthorizedUser() {
    return Promise.reject(new Error('User offboarding service is unavailable'));
  },
};

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private roles = cloneDefaultAuthRoles();
  private users = cloneDefaultAuthUsers(this.roles);
  private identityCacheRevision = 0;
  private readonly apiTokenLastUsedFlush = new Map<string, number>();
  private readonly apiTokenRateLimits = new Map<
    string,
    { windowStart: number; count: number }
  >();

  constructor(
    private readonly prismaService: PrismaService,
    @Inject(forwardRef(() => AuditService))
    private readonly auditService: AuditService,
    @Inject(forwardRef(() => TenantsService))
    private readonly tenantsService: TenantsService,
    private readonly tenantContextService: TenantContextService,
    private readonly loginLockoutService: LoginLockoutService,
    private readonly claimCodeService: ClaimCodeService,
    @Optional()
    private readonly singleCompanyBootstrap?: SingleCompanyBootstrapService,
    @Optional()
    private readonly deploymentProfile: DeploymentProfileService = new DeploymentProfileService(),
    @Optional()
    @Inject(USER_OFFBOARDING_PORT)
    private readonly userOffboarding: UserOffboardingPort = unavailableUserOffboarding,
  ) {}

  async onModuleInit(): Promise<void> {
    // Fail fast: a missing secret would silently use 'change-me' and accept forged tokens
    if (!process.env.AUTH_SESSION_SECRET) {
      throw new Error(
        'AUTH_SESSION_SECRET environment variable is not set. ' +
          'Generate at least 32 random characters and set this variable before starting the server.',
      );
    }

    const isConnected = await this.prismaService.connectIfConfigured();

    if (this.deploymentProfile.isSingleCompany) {
      if (!this.singleCompanyBootstrap) {
        throw new Error(
          'SingleCompanyBootstrapService is required for a single-company deployment',
        );
      }

      // Production main resolves the tenant before app.listen triggers module
      // hooks. Keep this fallback for tests and alternate Nest entrypoints.
      if (!this.deploymentProfile.selectedTenantId) {
        await this.singleCompanyBootstrap.initializeTenant();
      }
    }

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    await this.singleCompanyBootstrap?.ensureInitialAdministrator();
    this.roles = await this.loadRolesFromPrisma();
    this.users = await this.loadFromPrisma();
  }

  async register(input: RegisterRequest) {
    this.deploymentProfile.assertPublicRegistrationAvailable();
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for registration',
      );
    }

    assertNewPassword(input.password);

    const normalizedEmail = this.prismaService.connectionEnabled
      ? await normalizeAuthIdentifier(this.prismaService, input.email)
      : input.email.trim().toLowerCase();
    const normalizedLogin = normalizedEmail;

    if (
      !normalizedEmail ||
      !input.password.trim() ||
      !input.companyName.trim()
    ) {
      throw new BadRequestException(
        'Company name, email, and password are required',
      );
    }

    // In multi-tenant mode the same email can exist in different tenants,
    // so we no longer block registration based on global email uniqueness.

    // Create tenant (trialEndsAt and status are set by createTenant)
    const tenant = await this.tenantsService.createTenant({
      name: input.companyName.trim(),
      slug: (input.slug ?? '').trim(),
      country: input.country.trim() || 'IL',
      defaultLocale: input.locale.trim() || 'en',
      defaultCurrency: input.defaultCurrency.trim() || 'USD',
    });

    // Resolve system_admin role permissions
    const adminRoles = ['system_admin'];
    const adminPermissions = this.resolveUserPermissions(adminRoles);

    const userId = randomUUID();
    const userRecord: AuthSeedUserRecord = {
      id: userId,
      tenantId: tenant.id,
      login: normalizedLogin,
      email: normalizedEmail,
      displayName: input.companyName.trim(),
      passwordHash: hashPassword(input.password),
      roles: adminRoles,
      permissions: adminPermissions,
      isActive: true,
      lastLoginAt: null,
    };

    await this.prismaService.authUser.create({
      data: {
        id: userRecord.id,
        tenantId: tenant.id,
        login: userRecord.login,
        email: userRecord.email,
        displayName: userRecord.displayName,
        passwordHash: userRecord.passwordHash,
        rolesJson: userRecord.roles,
        permissionsJson: userRecord.permissions,
        isActive: userRecord.isActive,
      },
    }).catch(rethrowIdentityConflict);

    // Add to in-memory cache
    this.users = [...this.users, userRecord].sort((a, b) =>
      a.login.localeCompare(b.login),
    );

    await this.auditService.recordEvent({
      actorUserId: userRecord.id,
      actorLogin: userRecord.login,
      action: 'auth.register',
      entityType: 'auth_user',
      entityId: userRecord.id,
      entityLabel: userRecord.login,
      detail: { tenantId: tenant.id, companyName: tenant.name },
    });

    const authUser = toAuthUser(userRecord);
    const token = this.signToken(authUser, userRecord.authorizationEpoch ?? 0);
    return {
      claimCode: this.claimCodeService.issue(token),
      user: authUser,
      tenantSlug: tenant.slug,
    };
  }

  async login(
    credentials: LoginRequest,
    context?: { ip?: string | null; userAgent?: string | null },
  ): Promise<LoginResponse> {
    // Burn before tenant validation too: a matching grant is single-use even
    // when presented to the wrong realm or with the wrong workspace.
    const recovery = credentials.recoveryGrant
      ? await burnLoginRecoveryGrant(
          this.prismaService,
          credentials.recoveryGrant,
        )
      : null;
    if (this.deploymentProfile.isSingleCompany) {
      const selectedTenantId = this.deploymentProfile.selectedTenantId;
      if (credentials.tenantId && credentials.tenantId !== selectedTenantId) {
        this.deploymentProfile.assertTenantAllowed(credentials.tenantId);
      }
      credentials.tenantId = selectedTenantId ?? undefined;
    }
    // Resolve tenant by slug when tenantSlug is provided and tenantId is not
    if (credentials.tenantSlug && !credentials.tenantId) {
      if (this.prismaService.connectionEnabled) {
        const tenant = await this.prismaService.tenant.findUnique({
          where: { slug: credentials.tenantSlug },
        });
        if (tenant) {
          credentials.tenantId = tenant.id;
        }
        // If slug not found, fall through — slug is advisory for new tenants
      }
    }

    const rawIdentifier = credentials.login ?? '';
    const identifier = this.prismaService.connectionEnabled
      ? await normalizeAuthIdentifier(this.prismaService, rawIdentifier)
      : rawIdentifier.trim().toLowerCase();

    if (recovery?.userType === 'auth_user' && recovery.recoveryTenantId) {
      const beforeLock = await this.prismaService.authUser.findUnique({
        where: { id: recovery.userId }, select: { passwordHash: true },
      });
      const proof = this.checkLoginPassword(credentials.password, beforeLock?.passwordHash);
      let committedUser: AuthSeedUserRecord | undefined;
      const recovered = await this.prismaService.$transaction(async (tx) => {
        if (
          !(await lockAuthUserActorFence(
            tx,
            recovery.recoveryTenantId!,
            recovery.userId,
          ))
        )
          return null;
        const current = await tx.authUser.findUnique({
          where: { id: recovery.userId },
        });
        const requestedTenant = credentials.tenantSlug
          ? await tx.tenant.findUnique({
              where: { slug: credentials.tenantSlug },
            })
          : null;
        if (
          !current ||
          !current.isActive ||
          current.principalType !== 'human' ||
          !(await authConfirmedIdentifierMatches(tx, current.tenantId, current.id, rawIdentifier)) ||
          (credentials.tenantId && credentials.tenantId !== current.tenantId) ||
          (credentials.tenantSlug &&
            requestedTenant?.id !== current.tenantId) ||
          !recoveryMatches(
            recovery,
            'auth_user',
            current.id,
            current.tenantId,
            current.authorizationEpoch,
          )
        )
          return null;
        const candidate = this.mapPersistedUser(current);
        const result = await this.completePasswordLogin(
          candidate,
          credentials,
          context,
          tx,
          proof,
        );
        committedUser = candidate;
        return result;
      });
      if (recovered && committedUser) {
        const cached = this.users.find((u) => u.id === committedUser!.id);
        if (cached) Object.assign(cached, committedUser);
        return recovered;
      }
    }

    // FEAT-089 account lockout: refuse before doing any work or password
    // verification when the identifier is currently locked. Lock against the
    // identifier itself (not user id) so attempts on unknown emails still
    // count toward the limit and we don't leak which logins exist.
    if (identifier) {
      const lock = await this.loginLockoutService.check(identifier);
      if (lock.locked) {
        const retrySeconds = lock.retryAt
          ? Math.max(0, Math.ceil((lock.retryAt.getTime() - Date.now()) / 1000))
          : undefined;
        this.logger.warn(
          `Login locked for ${identifier} after ${lock.failures} failures (retry in ~${retrySeconds ?? '?'}s)`,
        );
        // Audit signal — surfaced in Internal Dashboard "Security signals".
        await this.auditService
          .recordEvent({
            actorLogin: identifier,
            action: 'auth.login_blocked',
            entityType: 'auth_user',
            entityLabel: identifier,
            detail: {
              reason: 'account_lockout',
              failures: lock.failures,
              retryAfterSeconds: retrySeconds ?? null,
              ip: context?.ip ?? null,
            },
          })
          .catch(() => undefined);
        throw new HttpException(
          {
            message:
              'Account temporarily locked due to too many failed login attempts. Try again later.',
            code: 'ACCOUNT_LOCKED',
            retryAfterSeconds: retrySeconds,
          },
          HttpStatus.LOCKED,
        );
      }
    }

    // When tenantId is known, scope the user lookup to that tenant.
    // Otherwise fall back to global search (e.g. during first login before tenant is resolved).
    const candidates = this.prismaService.connectionEnabled
      ? (await findAuthUsersByPasswordIdentifier(this.prismaService, rawIdentifier, credentials.tenantId)).map((record) => this.mapPersistedUser(record))
      : this.users.filter(
      (u) =>
        u.isActive &&
        isHumanPrincipal(u.principalType) &&
        (u.login === identifier || u.email === identifier),
    );
    let candidate: (typeof candidates)[number] | null = null;
    if (credentials.tenantId) {
      candidate =
        candidates.find((u) => u.tenantId === credentials.tenantId) ?? null;
    } else if (candidates.length <= 1) {
      candidate = candidates[0] ?? null;
    } else {
      // Same identifier exists in multiple tenants. Disambiguate by the
      // password the user actually typed — pick the candidate whose hash
      // matches. Avoids the previous `candidates[0]` arbitrary pick that
      // could log a user into the wrong tenant (or fail with valid creds).
      const matches = candidates.filter(
        (u) =>
          typeof credentials.password === 'string' &&
          verifyPassword(credentials.password, u.passwordHash),
      );
      if (matches.length === 1) {
        candidate = matches[0] ?? null;
      } else if (matches.length > 1) {
        // Two tenants share both identifier and password — refuse to guess.
        throw new UnauthorizedException(
          'Multiple workspaces match these credentials — specify a workspace and try again',
        );
      }
      // matches.length === 0 → leave candidate null → "invalid login or password" below
    }

    return this.completePasswordLogin(candidate, credentials, context);
  }

  private checkLoginPassword(password: string, hash?: string | null) {
    const matched = verifyLoginPassword(password, hash);
    const replacement = matched && hash && !hash.startsWith('$2b$') && !hash.startsWith('$2a$')
      ? hashPassword(password) : undefined;
    return { hash, matched, replacement };
  }

  private async completePasswordLogin(
    candidate: AuthSeedUserRecord | null,
    credentials: LoginRequest,
    context?: { ip?: string | null; userAgent?: string | null },
    transaction?: Prisma.TransactionClient,
    checked?: ReturnType<AuthService['checkLoginPassword']>,
  ): Promise<LoginResponse> {
    if (candidate && this.prismaService.connectionEnabled && !transaction) {
      const proof = this.checkLoginPassword(credentials.password, candidate.passwordHash);
      const userId = candidate.id, tenantId = candidate.tenantId;
      if (!tenantId) throw new UnauthorizedException('Invalid login or password');
      return this.prismaService.$transaction(async tx => {
        if (!(await lockAuthUserActorFence(tx, tenantId, userId))) throw new UnauthorizedException('Invalid login or password');
        const current = (await findAuthUsersByPasswordIdentifier(tx, credentials.login ?? '', tenantId)).find(u => u.id === userId);
        return this.completePasswordLogin(current ? this.mapPersistedUser(current) : null, credentials, context, tx, proof);
      });
    }
    const database = transaction ?? this.prismaService;
    const identifier = this.prismaService.connectionEnabled
      ? await normalizeAuthIdentifier(database, credentials.login ?? '')
      : credentials.login?.trim().toLowerCase() ?? '';
    const proof = checked ?? this.checkLoginPassword(credentials.password, candidate?.passwordHash);
    const passwordMatched = proof.matched && proof.hash === candidate?.passwordHash;
    if (!candidate || !passwordMatched) {
      // Record the failure before throwing so subsequent attempts count.
      if (identifier) {
        await this.loginLockoutService.record({
          identifier,
          userId: candidate?.id ?? null,
          tenantId: candidate?.tenantId ?? null,
          ip: context?.ip ?? null,
          userAgent: context?.userAgent ?? null,
          success: false,
        });
      }
      throw new UnauthorizedException('Invalid login or password');
    }

    // Migrate legacy SHA-256 hash to bcrypt on first successful login
    if (proof.replacement) {
      candidate.passwordHash = proof.replacement;
      if (this.prismaService.connectionEnabled) {
        await database.authUser.update({
          where: { id: candidate.id },
          data: { passwordHash: candidate.passwordHash },
        });
      }
    }

    const user = candidate;

    if (this.prismaService.connectionEnabled) {
      await database.authUser.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });
    }

    user.lastLoginAt = new Date().toISOString();

    // Record successful attempt — also resets the failure streak for this
    // identifier (the lockout query stops counting at the first success).
    await this.loginLockoutService.record({
      identifier,
      userId: user.id,
      tenantId: user.tenantId,
      ip: context?.ip ?? null,
      userAgent: context?.userAgent ?? null,
      success: true,
    });

    await this.auditService.recordEvent({
      actorUserId: user.id,
      actorLogin: user.login,
      action: 'auth.login',
      entityType: 'auth_user',
      entityId: user.id,
      entityLabel: user.login,
      detail: { method: 'password' },
    });

    const authUser = toAuthUser(user);

    let pendingLegalAcceptances: string[] | undefined;
    try {
      const { pendingDocTypes } = await this.checkPendingAcceptances(
        authUser.tenantId,
        authUser.id,
      );
      if (pendingDocTypes.length > 0) {
        pendingLegalAcceptances = pendingDocTypes;
      }
    } catch {
      // Non-blocking: legal acceptance check must never prevent login
    }

    // Resolve tenant slug so the web layer can detect subdomain mismatch
    // and redirect via the claim flow. Best-effort — login must not fail
    // because of a slug lookup hiccup.
    let tenantSlug: string | undefined;
    if (authUser.tenantId) {
      try {
        tenantSlug = (await this.tenantsService.getTenant(authUser.tenantId))
          .slug;
      } catch {
        tenantSlug = undefined;
      }
    }

    const token = this.signToken(authUser, user.authorizationEpoch ?? 0);
    return {
      token,
      user: authUser,
      ...(pendingLegalAcceptances !== undefined && { pendingLegalAcceptances }),
      ...(tenantSlug
        ? { tenantSlug, claimCode: this.claimCodeService.issue(token) }
        : {}),
    };
  }

  async checkPendingAcceptances(
    tenantId: string,
    userId: string,
  ): Promise<{ hasPending: boolean; pendingDocTypes: string[] }> {
    if (!this.prismaService.connectionEnabled) {
      return { hasPending: false, pendingDocTypes: [] };
    }

    const DOC_TYPES = ['terms', 'privacy', 'dpa'] as const;
    const now = new Date();

    // For each docType, find the latest effective version
    const latestVersions = await Promise.all(
      DOC_TYPES.map(async (docType) => {
        const version = await this.prismaService.legalDocumentVersion.findFirst(
          {
            where: { docType, effectiveAt: { lte: now } },
            orderBy: { effectiveAt: 'desc' },
          },
        );
        return { docType, version };
      }),
    );

    // Check which versions are missing an acceptance for this user/tenant (parallel)
    const pendingFlags = await Promise.all(
      latestVersions.map(async ({ docType, version }) => {
        if (!version) return null; // no published version — not blocking

        const acceptance = await this.prismaService.legalAcceptance.findFirst({
          where: { versionId: version.id, userId, tenantId },
        });

        return acceptance ? null : docType;
      }),
    );

    const pendingDocTypes = (pendingFlags as (string | null)[]).filter(
      (d): d is string => d !== null,
    );
    return { hasPending: pendingDocTypes.length > 0, pendingDocTypes };
  }

  listUsers(tenantId: string): ManagedUserSummary[] {
    return this.users
      .filter(
        (user) => user.tenantId === tenantId && isHumanPrincipal(user.principalType),
      )
      .map((user) => this.toManagedUserSummary(user));
  }

  private static readonly PORTAL_ROLES = new Set([
    'customer_viewer',
    'customer_manager',
  ]);

  listRoles(): RoleCatalogItem[] {
    const tenantId = this.tenantContextService.getTenantId();
    return this.roles
      .filter(
        (role) =>
          !AuthService.PORTAL_ROLES.has(role.code) &&
          role.code !== SERVICE_AGENT_ROLE,
      )
      .map((role) => this.toRoleCatalogItem(role, tenantId));
  }

  async getUserWorkspace(userId: string): Promise<UserWorkspace> {
    const tenantId = this.tenantContextService.getTenantId();
    if (this.prismaService.connectionEnabled) {
      const current = await this.prismaService.authUser.findFirst({ where: { id: userId, tenantId, principalType: 'human' } });
      if (!current) throw new BadRequestException('User not found');
      const summary = this.toManagedUserSummary(this.mapPersistedUser(current));
      const substitute = current.substituteUserId ? await this.prismaService.authUser.findFirst({
        where: { id: current.substituteUserId, tenantId, principalType: 'human', isActive: true }, select: { displayName: true },
      }) : null;
      summary.substituteUserName = substitute?.displayName ?? null;
      return { user: summary, auditTrail: await this.auditService.listEntityEvents('auth_user', userId) };
    }
    const user = this.users.find(
      (entry) =>
        entry.id === userId &&
        entry.tenantId === tenantId &&
        isHumanPrincipal(entry.principalType),
    );

    if (!user) {
      throw new BadRequestException('User not found');
    }

    return {
      user: this.toManagedUserSummary(user),
      auditTrail: await this.auditService.listEntityEvents('auth_user', userId),
    };
  }

  async getRoleWorkspace(roleCode: string): Promise<RoleWorkspace> {
    const role = this.requireRole(roleCode);
    const tenantId = this.tenantContextService.getTenantId();

    return {
      role: this.toRoleCatalogItem(role, tenantId),
      availablePermissions: [...ALL_PERMISSION_CODES],
      assignedUsers: this.users
        .filter(
          (user) =>
            user.tenantId === tenantId &&
            isHumanPrincipal(user.principalType) &&
            user.roles.includes(role.code),
        )
        .map((user) => this.toManagedUserSummary(user)),
      auditTrail: await this.auditService.listEntityEvents(
        'auth_role',
        role.code,
      ),
    };
  }

  async createUser(input: CreateUserRequest, actor: AuthUser) {
    assertNewPassword(input.password);
    const normalizedLogin = this.prismaService.connectionEnabled
      ? await normalizeAuthIdentifier(this.prismaService, input.login)
      : input.login.trim().toLowerCase();
    const roles = this.normalizeRoles(input.roles);

    if (
      !normalizedLogin ||
      !input.password.trim() ||
      !input.displayName.trim()
    ) {
      throw new BadRequestException(
        'Login, password, and display name are required',
      );
    }

    if (!this.prismaService.connectionEnabled && this.users.some((user) => user.tenantId === this.tenantContextService.getTenantId() && (user.login === normalizedLogin || user.email === normalizedLogin))) {
      throw new BadRequestException('Login already exists');
    }

    const tenantId = this.tenantContextService.getTenantId();

    const user: AuthSeedUserRecord = {
      id: randomUUID(),
      tenantId,
      login: normalizedLogin,
      email: input.email?.trim() || undefined,
      displayName: input.displayName.trim(),
      passwordHash: hashPassword(input.password),
      roles,
      permissions: this.resolveUserPermissions(roles),
      isActive: true,
      lastLoginAt: null,
    };

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.authUser.create({
        data: {
          id: user.id,
          tenantId: user.tenantId,
          login: user.login,
          email: user.email,
          displayName: user.displayName,
          passwordHash: user.passwordHash,
          rolesJson: user.roles,
          permissionsJson: user.permissions,
          isActive: user.isActive,
        },
      }).catch(rethrowIdentityConflict);
    }

    // Publish only after the DB trigger/unique boundary has accepted the user.
    this.users = [...this.users, user].sort((left, right) => left.login.localeCompare(right.login));

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.user_created',
      entityType: 'auth_user',
      entityId: user.id,
      entityLabel: user.login,
      detail: { roles: user.roles },
    });

    return { user: this.toManagedUserSummary(user) };
  }

  /** Passwordless record behind a service account; the identity boundary still applies. */
  async createServicePrincipalRecord(input: {
    id: string;
    tenantId: string;
    login: string;
    displayName: string;
    permissions: PermissionCode[];
  }) {
    const row = await this.prismaService.authUser
      .create({
        data: {
          id: input.id,
          tenantId: input.tenantId,
          login: input.login,
          displayName: input.displayName,
          passwordHash: null,
          principalType: 'service',
          rolesJson: [SERVICE_AGENT_ROLE],
          permissionsJson: input.permissions,
          isActive: true,
        },
      })
      .catch(rethrowIdentityConflict);
    this.users = [...this.users, this.mapPersistedUser(row)].sort((left, right) =>
      left.login.localeCompare(right.login),
    );
    return row;
  }

  async updateUserRoles(
    userId: string,
    input: UpdateUserRolesRequest,
    actor: AuthUser,
  ) {
    const user = this.requireManagedUser(userId, actor.tenantId);
    const roles = this.normalizeRoles(input.roles);

    if (
      user.roles.includes('system_admin') &&
      !roles.includes('system_admin')
    ) {
      const otherAdmins = this.users.filter(
        (u) =>
          u.id !== user.id &&
          u.tenantId === actor.tenantId &&
          u.isActive &&
          u.roles.includes('system_admin'),
      );
      if (otherAdmins.length === 0) {
        throw new BadRequestException(
          'Cannot remove system_admin from the last active administrator',
        );
      }
    }

    const permissions = this.resolveUserPermissions(roles);
    const revokesPermission = hasPermissionRevocation(
      user.permissions,
      permissions,
    );

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (transaction) => {
        if (revokesPermission) {
          const actorLocked = await lockAuthUserActorFence(
            transaction,
            actor.tenantId,
            user.id,
          );
          if (!actorLocked) throw new BadRequestException('User not found');
        }
        const updated = await transaction.authUser.updateMany({
          where: { id: user.id, tenantId: actor.tenantId },
          data: {
            rolesJson: roles,
            permissionsJson: permissions,
            ...(revokesPermission
              ? { authorizationEpoch: { increment: 1 } }
              : {}),
          },
        });
        if (updated.count !== 1) {
          throw new BadRequestException('User not found');
        }
      });
    }

    user.roles = roles;
    user.permissions = permissions;
    if (revokesPermission) {
      user.authorizationEpoch = (user.authorizationEpoch ?? 0) + 1;
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.user_roles_updated',
      entityType: 'auth_user',
      entityId: user.id,
      entityLabel: user.login,
      detail: { roles: user.roles },
    });

    return { user: this.toManagedUserSummary(user) };
  }

  async updateRolePermissions(
    roleCode: string,
    input: UpdateRolePermissionsRequest,
    actor: AuthUser,
  ) {
    const role = this.requireRole(roleCode);

    if (role.code === SERVICE_AGENT_ROLE) {
      throw new BadRequestException(
        'The service agent role is defined by the product and cannot be edited',
      );
    }

    // SEC-023: Only allow updating roles that belong to the actor's tenant.
    // Roles without tenantId are system/shared — also blocked from tenant modification.
    if (role.tenantId !== actor.tenantId) {
      throw new BadRequestException(
        'Cannot modify roles belonging to another tenant',
      );
    }

    const permissions = this.normalizePermissions(input.permissions);

    // Only propagate permission changes to users within the actor's tenant
    const affectedUsers = this.users.filter(
      (user) =>
        user.tenantId === actor.tenantId && user.roles.includes(role.code),
    );

    const nextRoleCatalog = this.roles.map((entry) =>
      entry.code === role.code ? { ...entry, permissions } : entry,
    );
    const affectedUpdates = affectedUsers.map((user) => {
      const nextPermissions = resolvePermissions(user.roles, nextRoleCatalog);
      return {
        user,
        nextPermissions,
        revokesPermission: hasPermissionRevocation(
          user.permissions,
          nextPermissions,
        ),
      };
    });

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (transaction) => {
        const revokedUsers = affectedUpdates
          .filter((entry) => entry.revokesPermission)
          .sort((left, right) => left.user.id.localeCompare(right.user.id));
        for (const entry of revokedUsers) {
          const actorLocked = await lockAuthUserActorFence(
            transaction,
            actor.tenantId,
            entry.user.id,
          );
          if (!actorLocked) throw new BadRequestException('User not found');
        }

        const updatedRole = await transaction.authRole.updateMany({
          where: { code: role.code, tenantId: actor.tenantId },
          data: { permissionsJson: permissions },
        });
        if (updatedRole.count !== 1) {
          throw new BadRequestException('Role not found');
        }

        for (const entry of affectedUpdates) {
          const updatedUser = await transaction.authUser.updateMany({
            where: { id: entry.user.id, tenantId: actor.tenantId },
            data: {
              permissionsJson: entry.nextPermissions,
              ...(entry.revokesPermission
                ? { authorizationEpoch: { increment: 1 } }
                : {}),
            },
          });
          if (updatedUser.count !== 1) {
            throw new BadRequestException('User not found');
          }
        }
      });
    }

    role.permissions = permissions;
    for (const entry of affectedUpdates) {
      entry.user.permissions = entry.nextPermissions;
      if (entry.revokesPermission) {
        entry.user.authorizationEpoch =
          (entry.user.authorizationEpoch ?? 0) + 1;
      }
    }

    const tenantAffectedUsers = affectedUsers;

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.role_permissions_updated',
      entityType: 'auth_role',
      entityLabel: role.code,
      detail: {
        permissions: role.permissions,
        affectedUsers: tenantAffectedUsers.map((user) => user.login),
      },
    });

    return { role: this.toRoleCatalogItem(role) };
  }

  async setUserActive(
    userId: string,
    input: SetUserActiveRequest,
    actor: AuthUser,
  ) {
    const user = this.requireManagedUser(userId, actor.tenantId);

    if (
      user.isActive &&
      !input.isActive &&
      user.roles.includes('system_admin')
    ) {
      const otherAdmins = this.users.filter(
        (u) =>
          u.id !== user.id &&
          u.tenantId === actor.tenantId &&
          u.isActive &&
          u.roles.includes('system_admin'),
      );
      if (otherAdmins.length === 0) {
        throw new BadRequestException(
          'Cannot deactivate the last active administrator',
        );
      }
    }

    const isDeactivation = !input.isActive;
    if (isDeactivation) {
      if (this.prismaService.connectionEnabled) {
        await this.userOffboarding.offboardAuthorizedUser(
          actor,
          user.id,
          async (transaction) => {
            const updated = await transaction.authUser.updateMany({
              where: { id: user.id, tenantId: actor.tenantId },
              data: {
                isActive: false,
                ...(user.isActive ? { disabledAt: new Date() } : {}),
                authorizationEpoch: { increment: 1 },
              },
            });
            if (updated.count !== 1) {
              throw new BadRequestException('User not found');
            }
            // Reactivation must not bring old tokens and AI connections back (#34).
            await revokeUserApiCredentials(transaction, actor.tenantId, user.id);
          },
        );
      } else {
        await this.userOffboarding.offboardAuthorizedUser(actor, user.id);
      }
    } else if (this.prismaService.connectionEnabled) {
      const updated = await this.prismaService.$transaction(async tx => {
        if (!(await lockAuthUserActorFence(tx, actor.tenantId, user.id))) throw new BadRequestException('User not found');
        if (await tx.piiAnonymizationLog.findFirst({ where: { tenantId: actor.tenantId, entityTable: 'auth_users', entityId: user.id,
          fieldsErased: { has: 'credentials' } } })) throw new BadRequestException('Erased identity cannot be reactivated');
        return tx.authUser.updateMany({ where: { id: user.id, tenantId: actor.tenantId }, data: { isActive: input.isActive, disabledAt: null } });
      });
      if (updated.count !== 1) {
        throw new BadRequestException('User not found');
      }
    }

    if (isDeactivation) {
      user.authorizationEpoch = (user.authorizationEpoch ?? 0) + 1;
    }
    user.isActive = input.isActive;

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: user.isActive ? 'auth.user_activated' : 'auth.user_deactivated',
      entityType: 'auth_user',
      entityId: user.id,
      entityLabel: user.login,
      detail: { isActive: user.isActive },
    });

    return { user: this.toManagedUserSummary(user) };
  }

  async authenticateBearerToken(
    token: string,
  ): Promise<{ user: AuthUser; auth: ApiTokenAuthContext }> {
    if (token.startsWith(MCP_ACCESS_TOKEN_PREFIX)) {
      const result = await this.authenticateMcpOAuthToken(token);
      this.deploymentProfile.assertTenantAllowed(result.user.tenantId);
      return result;
    }
    if (token.startsWith(API_TOKEN_PREFIX)) {
      const result = await this.authenticateApiToken(token);
      this.deploymentProfile.assertTenantAllowed(result.user.tenantId);
      return result;
    }

    const sessionPrincipal = this.verifyToken(token);
    const user = await this.revalidateSessionActor(sessionPrincipal);
    this.deploymentProfile.assertTenantAllowed(user.tenantId);
    return {
      user,
      auth: {
        source: 'session',
        sessionId: sessionPrincipal.sessionId,
        authorizationEpoch: sessionPrincipal.authorizationEpoch,
      },
    };
  }

  async getCurrentUser(token: string): Promise<AuthUser> {
    return (await this.authenticateBearerToken(token)).user;
  }

  async resolveTenantIdFromBearerToken(token: string): Promise<string | null> {
    if (token.startsWith(MCP_ACCESS_TOKEN_PREFIX)) {
      const tenantId = await this.resolveMcpOAuthTenantId(token);
      this.deploymentProfile.assertTenantAllowed(tenantId);
      return tenantId;
    }
    if (token.startsWith(API_TOKEN_PREFIX)) {
      const tenantId = await this.resolveApiTokenTenantId(token);
      this.deploymentProfile.assertTenantAllowed(tenantId);
      return tenantId;
    }

    const payload = this.verifyToken(token);
    const tenantId = payload.tenantId ?? null;
    this.deploymentProfile.assertTenantAllowed(tenantId);
    return tenantId;
  }

  async listApiTokens(actor: AuthUser): Promise<{ items: ApiTokenSummary[] }> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for API tokens',
      );
    }

    const tokens = await this.prismaService.apiToken.findMany({
      where: { tenantId: actor.tenantId, userId: actor.id },
      orderBy: { createdAt: 'desc' },
    });

    return { items: tokens.map((token) => this.toApiTokenSummary(token)) };
  }

  /**
   * An administrator acting for a service account must supply the browser proof
   * captured by AuthGuard. Only trusted internal service-owner-only callers (no
   * separate auditActor) may issue without a human session; no HTTP route uses
   * that internal path.
   */
  async createApiToken(
    actor: AuthUser,
    input: CreateApiTokenRequest,
    auditActor: AuthUser = actor,
    sessionAuth?: RequestAuthContext,
  ): Promise<CreateApiTokenResponse> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for API tokens',
      );
    }

    const name = input.name?.trim();
    if (!name) {
      throw new BadRequestException('Token name is required');
    }
    if (name.length > 80) {
      throw new BadRequestException('Token name must be 80 characters or less');
    }

    const requestedDays = Number(
      input.expiresInDays ?? API_TOKEN_DEFAULT_EXPIRY_DAYS,
    );
    const expiresInDays = Number.isFinite(requestedDays)
      ? Math.min(
          Math.max(1, Math.floor(requestedDays)),
          API_TOKEN_MAX_EXPIRY_DAYS,
        )
      : API_TOKEN_DEFAULT_EXPIRY_DAYS;
    const expiresAt = new Date(
      Date.now() + expiresInDays * 24 * 60 * 60 * 1000,
    );
    const rawToken = this.generateApiToken();
    const prefix = this.getApiTokenDisplayPrefix(rawToken);

    const token = await this.prismaService.$transaction(async tx => {
      await this.lockApiTokenOwner(tx, actor, sessionAuth, auditActor);
      return tx.apiToken.create({
      data: {
        tenantId: actor.tenantId,
        userId: actor.id,
        name,
        tokenHash: this.hashApiToken(rawToken),
        prefix,
        expiresAt,
      },
      });
    });

    await this.auditService.recordEvent({
      actorUserId: auditActor.id,
      actorLogin: auditActor.login,
      action: 'auth.api_token_created',
      entityType: 'api_token',
      entityId: token.id,
      entityLabel: name,
      detail: {
        tokenPrefix: prefix,
        expiresAt: expiresAt.toISOString(),
        ...(auditActor.id !== actor.id ? { ownerUserId: actor.id } : {}),
      },
    });

    return { token: rawToken, item: this.toApiTokenSummary(token) };
  }

  async revokeApiToken(
    actor: AuthUser,
    tokenId: string,
    auditActor: AuthUser = actor,
  ): Promise<{ ok: true }> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for API tokens',
      );
    }

    const existing = await this.prismaService.apiToken.findFirst({
      where: { id: tokenId, tenantId: actor.tenantId, userId: actor.id },
    });
    if (!existing) {
      throw new BadRequestException('API token not found');
    }
    if (existing.revokedAt) {
      return { ok: true };
    }

    await this.prismaService.apiToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });

    await this.auditService.recordEvent({
      actorUserId: auditActor.id,
      actorLogin: auditActor.login,
      action: 'auth.api_token_revoked',
      entityType: 'api_token',
      entityId: existing.id,
      entityLabel: existing.name,
      detail: { tokenPrefix: existing.prefix },
    });

    return { ok: true };
  }

  async rotateApiToken(
    actor: AuthUser,
    tokenId: string,
    auditActor: AuthUser = actor,
    sessionAuth?: RequestAuthContext,
  ): Promise<CreateApiTokenResponse> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for API tokens',
      );
    }

    const { existing, created } = await this.prismaService.$transaction(async tx => {
      // Validate the admitting session before any side effect. Recovery and
      // rotation serialize on the same principal, including successor creation.
      await this.lockApiTokenOwner(tx, actor, sessionAuth, auditActor);
      const existing = await tx.apiToken.findFirst({
        where: { id: tokenId, tenantId: actor.tenantId, userId: actor.id },
      });
      if (!existing) throw new BadRequestException('API token not found');
      const remainingDays = Math.max(1, Math.min(API_TOKEN_MAX_EXPIRY_DAYS,
        Math.ceil((existing.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000))));
      const rawToken = this.generateApiToken();
      if (!existing.revokedAt) {
        await tx.apiToken.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
      }
      const token = await tx.apiToken.create({ data: {
        tenantId: actor.tenantId, userId: actor.id,
        name: `${existing.name} (rotated)`.slice(0, 80),
        tokenHash: this.hashApiToken(rawToken), prefix: this.getApiTokenDisplayPrefix(rawToken),
        expiresAt: new Date(Date.now() + remainingDays * 24 * 60 * 60 * 1000),
      } });
      return { existing, created: { token: rawToken, item: this.toApiTokenSummary(token) } };
    });

    await this.auditService.recordEvent({
      actorUserId: auditActor.id, actorLogin: auditActor.login, action: 'auth.api_token_created',
      entityType: 'api_token', entityId: created.item.id, entityLabel: created.item.name,
      detail: { tokenPrefix: created.item.prefix, expiresAt: created.item.expiresAt,
        ...(auditActor.id !== actor.id ? { ownerUserId: actor.id } : {}) },
    });

    await this.auditService.recordEvent({
      actorUserId: auditActor.id,
      actorLogin: auditActor.login,
      action: 'auth.api_token_rotated',
      entityType: 'api_token',
      entityId: existing.id,
      entityLabel: existing.name,
      detail: {
        oldTokenPrefix: existing.prefix,
        newTokenPrefix: created.item.prefix,
        newTokenId: created.item.id,
      },
    });

    return created;
  }

  private async lockApiTokenOwner(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    sessionAuth: RequestAuthContext | undefined,
    auditActor: AuthUser,
  ) {
    const serviceOwner = actor.principalType === 'service';
    const issuer = serviceOwner && (auditActor.id !== actor.id || auditActor.principalType !== 'service')
      ? auditActor : undefined;
    if (issuer && issuer.tenantId !== actor.tenantId) throw new UnauthorizedException('Session security state changed');
    // Match identity-change transactions: collect, normalize, sort and dedupe
    // every AuthUser lock before taking any, regardless of which UUID is first.
    const ids = [...new Set([actor.id, ...(issuer ? [issuer.id] : [])].map(id => id.toLowerCase()))].sort();
    for (const id of ids) {
      if (!(await lockAuthUserActorFence(tx, actor.tenantId, id))) throw new UnauthorizedException('User not found or inactive');
    }
    const current = await tx.authUser.findFirst({ where: { id: actor.id, tenantId: actor.tenantId } });
    if (!current?.isActive || (serviceOwner && current.principalType !== 'service')) throw new UnauthorizedException('User not found or inactive');
    if (isHumanPrincipal(current.principalType)) assertCurrentHumanSession(actor, sessionAuth, current);
    if (issuer) {
      const currentIssuer = await tx.authUser.findFirst({ where: { id: issuer.id, tenantId: actor.tenantId } });
      if (!currentIssuer) throw new UnauthorizedException('User not found or inactive');
      assertCurrentHumanSession(issuer, sessionAuth, currentIssuer);
    }
  }

  /**
   * Extends a browser session that is still in use, without a password.
   *
   * The session used to expire a fixed eight hours after sign-in with no way to
   * extend it, so a working day was interrupted by a forced login (BUG-207).
   * Renewal is deliberately not a free pass: the token is verified, the actor is
   * revalidated against the database — so a revoked, deactivated or
   * epoch-bumped user cannot renew — and the extension stops at an absolute
   * deadline measured from the original sign-in, not from the last renewal.
   *
   * The session id is preserved: it binds in-flight flows such as the email
   * OAuth connect, which compares the hashed session id.
   */
  async renewSession(
    rawToken: string,
  ): Promise<{ token: string; user: AuthUser; expiresInSeconds: number }> {
    const principal = verifyToken(rawToken, this.getSecret());
    const user = await this.revalidateSessionActor(principal);

    const nowSeconds = Math.floor(Date.now() / 1000);
    const renewal = sessionRenewal(principal, nowSeconds);
    if (!renewal.renewable) {
      throw new UnauthorizedException('Session maximum lifetime reached');
    }

    // The renewed token must never outlive the absolute deadline, so near the
    // end of a session the last renewal is deliberately shorter than a full TTL.
    const remainingSeconds = renewal.absoluteDeadline - nowSeconds;
    const ttlSeconds = Math.min(TOKEN_TTL_SECONDS, remainingSeconds);
    const token = signToken(
      user,
      this.getSecret(),
      principal.authorizationEpoch,
      ttlSeconds,
      {
        sessionId: principal.sessionId,
        sessionStartedAt: principal.sessionStartedAt,
      },
    );
    return { token, user, expiresInSeconds: ttlSeconds };
  }

  async revalidateSessionActor(actor: SessionBoundAuthUser): Promise<AuthUser> {
    if (
      !actor.sessionId ||
      !Number.isInteger(actor.authorizationEpoch) ||
      actor.authorizationEpoch < 0
    ) {
      throw new UnauthorizedException('Browser session required');
    }

    if (this.prismaService.connectionEnabled) {
      const persistedUser = await this.prismaService.authUser.findUnique({
        where: { id: actor.id },
      });

      if (
        !persistedUser?.isActive ||
        !isHumanPrincipal(persistedUser.principalType) ||
        persistedUser.tenantId !== actor.tenantId
      ) {
        throw new UnauthorizedException('User not found or inactive');
      }

      if (persistedUser.authorizationEpoch !== actor.authorizationEpoch) {
        throw new UnauthorizedException('Session security state changed');
      }

      // toAuthUser strips internal fields (passwordHash etc.) before the result
      // lands in request.user and potentially in API responses
      return toAuthUser(this.mapPersistedUser(persistedUser));
    }

    const currentUser = this.users.find(
      (candidate) =>
        candidate.id === actor.id &&
        (candidate.tenantId ?? 'default') === actor.tenantId,
    );

    if (!currentUser?.isActive || !isHumanPrincipal(currentUser.principalType)) {
      throw new UnauthorizedException('User not found or inactive');
    }

    if ((currentUser.authorizationEpoch ?? 0) !== actor.authorizationEpoch) {
      throw new UnauthorizedException('Session security state changed');
    }

    return toAuthUser(currentUser);
  }

  private async authenticateApiToken(
    token: string,
  ): Promise<{ user: AuthUser; auth: ApiTokenAuthContext }> {
    if (!this.prismaService.connectionEnabled) {
      throw new UnauthorizedException(
        'API tokens require database-backed auth',
      );
    }

    const apiToken = await this.prismaService.apiToken.findUnique({
      where: { tokenHash: this.hashApiToken(token) },
      include: { user: true },
    });

    if (!apiToken || apiToken.revokedAt || apiToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid or expired API token');
    }

    // The one entry open to principalType=service. Sessions, OAuth and password
    // flows all require isHumanPrincipal; the internal AI employee stays out here.
    if (!apiToken.user?.isActive || apiToken.user.principalType === 'ai') {
      throw new UnauthorizedException('User not found or inactive');
    }

    this.enforceApiTokenRateLimit(apiToken.id);
    await this.flushApiTokenLastUsed(apiToken.id);

    return {
      user: toAuthUser(this.mapPersistedUser(apiToken.user)),
      auth: {
        source: 'api_token',
        tokenId: apiToken.id,
        tokenName: apiToken.name,
        tokenPrefix: apiToken.prefix,
      },
    };
  }

  private async authenticateMcpOAuthToken(
    token: string,
  ): Promise<{ user: AuthUser; auth: ApiTokenAuthContext }> {
    if (!this.prismaService.connectionEnabled) {
      throw new UnauthorizedException('AI connections require database-backed auth');
    }
    const grant = await findMcpAccessGrant(this.prismaService, token);
    if (!grant || grant.revokedAt || grant.accessExpiresAt <= new Date()) {
      throw new UnauthorizedException('Invalid or expired AI connection token');
    }
    if (
      !grant.user.isActive ||
      !isHumanPrincipal(grant.user.principalType) ||
      grant.user.tenantId !== grant.tenantId
    ) {
      throw new UnauthorizedException('User not found or inactive');
    }
    const now = Date.now();
    const lastFlush = this.apiTokenLastUsedFlush.get(grant.id) ?? 0;
    if (now - lastFlush >= API_TOKEN_LAST_USED_FLUSH_MS) {
      this.apiTokenLastUsedFlush.set(grant.id, now);
      await this.prismaService.mcpOAuthGrant.updateMany({
        where: { id: grant.id, revokedAt: null },
        data: { lastUsedAt: new Date(now) },
      });
    }
    this.enforceApiTokenRateLimit(`mcp:${grant.id}`);
    return {
      user: toAuthUser(this.mapPersistedUser(grant.user)),
      auth: {
        source: 'mcp_oauth',
        grantId: grant.id,
        clientId: grant.clientId,
        tokenPrefix: grant.tokenPrefix,
      },
    };
  }

  private async resolveMcpOAuthTenantId(token: string): Promise<string | null> {
    if (!this.prismaService.connectionEnabled) return null;
    const grant = await findMcpAccessGrant(this.prismaService, token);
    if (!grant || grant.revokedAt || grant.accessExpiresAt <= new Date()) return null;
    return grant.tenantId;
  }

  private async resolveApiTokenTenantId(token: string): Promise<string | null> {
    if (!this.prismaService.connectionEnabled) return null;

    const apiToken = await this.prismaService.apiToken.findUnique({
      where: { tokenHash: this.hashApiToken(token) },
      select: { tenantId: true, revokedAt: true, expiresAt: true },
    });

    if (!apiToken || apiToken.revokedAt || apiToken.expiresAt < new Date()) {
      return null;
    }

    return apiToken.tenantId;
  }

  private async flushApiTokenLastUsed(tokenId: string): Promise<void> {
    const now = Date.now();
    const lastFlush = this.apiTokenLastUsedFlush.get(tokenId) ?? 0;
    if (now - lastFlush < API_TOKEN_LAST_USED_FLUSH_MS) {
      return;
    }

    this.apiTokenLastUsedFlush.set(tokenId, now);
    await this.prismaService.apiToken.updateMany({
      where: { id: tokenId, revokedAt: null },
      data: { lastUsedAt: new Date(now) },
    });
  }

  private enforceApiTokenRateLimit(tokenId: string): void {
    const now = Date.now();
    const current = this.apiTokenRateLimits.get(tokenId);
    if (
      !current ||
      now - current.windowStart >= API_TOKEN_RATE_LIMIT_WINDOW_MS
    ) {
      this.apiTokenRateLimits.set(tokenId, { windowStart: now, count: 1 });
      return;
    }

    current.count += 1;
    if (current.count > API_TOKEN_RATE_LIMIT_MAX) {
      throw new HttpException(
        {
          message: 'API token rate limit exceeded',
          code: 'API_TOKEN_RATE_LIMIT_EXCEEDED',
          retryAfterSeconds: Math.ceil(
            (API_TOKEN_RATE_LIMIT_WINDOW_MS - (now - current.windowStart)) /
              1000,
          ),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private generateApiToken(): string {
    return `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  }

  private hashApiToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  private getApiTokenDisplayPrefix(token: string): string {
    return token.slice(0, 16);
  }

  private toApiTokenSummary(token: {
    id: string;
    name: string;
    prefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date;
    revokedAt: Date | null;
  }): ApiTokenSummary {
    return {
      id: token.id,
      name: token.name,
      prefix: token.prefix,
      createdAt: token.createdAt.toISOString(),
      lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
      expiresAt: token.expiresAt.toISOString(),
      revokedAt: token.revokedAt?.toISOString() ?? null,
    };
  }

  private signToken(user: AuthUser, authorizationEpoch = 0): string {
    return signToken(user, this.getSecret(), authorizationEpoch);
  }

  verifyToken(token: string): SessionBoundAuthUser {
    return verifyToken(token, this.getSecret());
  }

  private getSecret(): string {
    const secret = process.env.AUTH_SESSION_SECRET;
    if (!secret) {
      // onModuleInit already throws; this is a last-resort guard for tests/edge-cases
      throw new Error('AUTH_SESSION_SECRET is not set');
    }
    return secret;
  }

  private async seedIfNeeded(): Promise<void> {
    // Auth seeding always runs regardless of DATABASE_BASELINE_SEED.
    // Roles and the bootstrap user must exist in DB for RBAC to work.
    //
    // System roles are sourced from the code catalog (DEFAULT_ROLE_CATALOG).
    // On startup we upsert them so that permission additions in new releases
    // (e.g. companies.write added in 47f5b18) land in production without a
    // manual data migration. Custom tenant-created roles are never touched
    // here.
    const roles = cloneDefaultAuthRoles();
    const tenantId = this.deploymentProfile.isSingleCompany
      ? this.deploymentProfile.selectedTenantId
      : this.tenantContextService.getTenantId();
    if (!tenantId) {
      throw new Error(
        'System-role seed requires an initialized single-company tenant',
      );
    }

    // AuthRole.code is a global primary key even though roles carry tenantId.
    // Read every catalog role before mutating anything so a stale/shared DB can
    // never be partially changed before we discover that a fixed code belongs
    // to another tenant.
    const existingRoles = await Promise.all(
      roles.map((role) =>
        this.prismaService.authRole.findUnique({
          where: { code: role.code },
        }),
      ),
    );
    const foreignRoleConflicts = existingRoles.flatMap((role) =>
      role !== null && role.tenantId !== tenantId
        ? [`${role.code} (${role.tenantId})`]
        : [],
    );
    if (foreignRoleConflicts.length > 0) {
      throw new Error(
        `System-role seed refused: fixed role codes are owned by another tenant: ${foreignRoleConflicts.join(', ')}`,
      );
    }

    const existingByCode = new Map(
      existingRoles
        .filter((role): role is NonNullable<typeof role> => role !== null)
        .map((role) => [role.code, role]),
    );

    for (const role of roles) {
      const existingRole = existingByCode.get(role.code);

      if (!existingRole) {
        await this.prismaService.authRole.create({
          data: {
            code: role.code,
            tenantId,
            displayName: role.displayName,
            description: role.description,
            permissionsJson: role.permissions,
            isSystem: role.isSystem,
          },
        });
        continue;
      }

      // Only sync permissions for roles the catalog still marks as system.
      // If an admin has un-flagged isSystem (to "freeze" a role), leave it alone.
      if (existingRole.isSystem) {
        const currentSet = new Set(
          this.readStringArray(existingRole.permissionsJson),
        );
        const expectedSet = new Set<string>(role.permissions);
        const added = [...expectedSet].filter((p) => !currentSet.has(p));
        const removed = [...currentSet].filter((p) => !expectedSet.has(p));
        if (added.length > 0 || removed.length > 0) {
          this.logger.log(
            `Syncing system role "${role.code}" permissions from seed catalog ` +
              `(added: ${added.join(',') || 'none'}, removed: ${removed.join(',') || 'none'})`,
          );
          await this.prismaService.authRole.update({
            where: { code: role.code },
            data: {
              permissionsJson: role.permissions,
              displayName: role.displayName,
              description: role.description,
            },
          });
        }
      }
    }

    // Bootstrap tenant/user creation removed — tenants are created via /auth/register.
    // The old code auto-created a "Toplegen" tenant (00000000-...) on every startup,
    // which conflicted with proper multi-tenant registration flow.
  }

  private async loadRolesFromPrisma(): Promise<AuthRoleRecord[]> {
    const roles = await this.prismaService.authRole.findMany({
      orderBy: { code: 'asc' },
    });

    if (roles.length === 0) {
      return cloneDefaultAuthRoles();
    }

    return roles.map((role) => ({
      code: role.code,
      displayName: role.displayName,
      description: role.description,
      permissions: this.readStringArray(
        role.permissionsJson,
      ) as PermissionCode[],
      isSystem: role.isSystem,
      tenantId: role.tenantId,
    }));
  }

  async reloadFromDb(): Promise<void> {
    const revision = this.identityCacheRevision;
    this.roles = await this.loadRolesFromPrisma();
    const users = await this.loadFromPrisma();
    if (revision === this.identityCacheRevision) this.users = users;
  }

  private async loadFromPrisma(): Promise<AuthSeedUserRecord[]> {
    const users = await this.prismaService.authUser.findMany({
      orderBy: { login: 'asc' },
    });

    return users.map((user) => this.mapPersistedUser(user));
  }

  private normalizeRoles(roles: string[]): string[] {
    const normalizedRoles = Array.from(
      new Set(roles.map((role) => role.trim()).filter(Boolean)),
    );

    if (normalizedRoles.length === 0) {
      throw new BadRequestException('At least one role is required');
    }

    if (!areKnownRoles(normalizedRoles, this.roles)) {
      throw new BadRequestException('Unknown role supplied');
    }

    if (normalizedRoles.includes(SERVICE_AGENT_ROLE)) {
      throw new BadRequestException(
        'The service agent role belongs to service accounts only',
      );
    }

    return normalizedRoles;
  }

  private normalizePermissions(
    permissions: PermissionCode[],
  ): PermissionCode[] {
    const normalizedPermissions = Array.from(new Set(permissions));
    const knownPermissions = new Set<PermissionCode>(ALL_PERMISSION_CODES);

    if (
      !normalizedPermissions.every((permission) =>
        knownPermissions.has(permission),
      )
    ) {
      throw new BadRequestException('Unknown permission supplied');
    }

    return normalizedPermissions;
  }

  private readStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    return value.filter((item): item is string => typeof item === 'string');
  }

  private readPermissionArray(
    _value: unknown,
    roles: string[],
  ): PermissionCode[] {
    // Always resolve from current role definitions so that permission changes
    // propagate without requiring per-user DB updates.
    return this.resolveUserPermissions(roles);
  }

  identityActorFromRecord(user: PersistedIdentityUser): AuthUser {
    return toAuthUser(this.mapPersistedUser(user));
  }

  async refreshIdentityCache(tenantId: string, userId: string): Promise<void> {
    // Remove first; no delayed pre-commit snapshot is ever published.
    this.identityCacheRevision += 1;
    this.users = this.users.filter((u) => u.id !== userId || u.tenantId !== tenantId);
    if (!this.prismaService.connectionEnabled) return;
    await this.prismaService.$transaction(async (tx) => {
      if (!(await lockAuthUserActorFence(tx, tenantId, userId))) return;
      const current = await tx.authUser.findFirst({ where: { id: userId, tenantId } });
      if (current) this.users = [...this.users.filter((u) => u.id !== userId), this.mapPersistedUser(current)];
    });
  }

  private mapPersistedUser(user: {
    id: string;
    tenantId?: string;
    login: string;
    email: string | null;
    displayName: string;
    avatarUrl?: string | null;
    position?: string | null;
    passwordHash: string | null;
    rolesJson: unknown;
    permissionsJson: unknown;
    principalType?: string;
    authorizationEpoch?: number;
    isActive: boolean;
    lastLoginAt: Date | null;
    inviteToken?: string | null;
    portalCompanyId?: string | null;
    portalRole?: string | null;
    outOfOffice?: boolean;
    outOfOfficeFrom?: Date | null;
    outOfOfficeTo?: Date | null;
    substituteUserId?: string | null;
  }): AuthSeedUserRecord {
    const roles = this.readStringArray(user.rolesJson);
    const principalType = normalizePrincipalType(user.principalType);
    // A service account always holds exactly the catalog role, whatever is stored.
    const permissions =
      principalType === 'service'
        ? this.resolveUserPermissions([SERVICE_AGENT_ROLE])
        : this.readPermissionArray(user.permissionsJson, roles);

    return {
      id: user.id,
      tenantId: user.tenantId ?? undefined,
      login: user.login,
      email: user.email ?? undefined,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl ?? null,
      position: user.position ?? null,
      passwordHash: user.passwordHash ?? '',
      roles,
      permissions,
      principalType,
      authorizationEpoch: user.authorizationEpoch ?? 0,
      isActive: user.isActive,
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      hasInvitePending: !!user.inviteToken && !user.lastLoginAt,
      portalCompanyId: user.portalCompanyId ?? null,
      portalRole: user.portalRole ?? null,
      outOfOffice: user.outOfOffice ?? false,
      outOfOfficeFrom: user.outOfOfficeFrom?.toISOString() ?? null,
      outOfOfficeTo: user.outOfOfficeTo?.toISOString() ?? null,
      substituteUserId: user.substituteUserId ?? null,
    };
  }

  async deleteUser(
    userId: string,
    actor: AuthUser,
  ): Promise<{ ok: boolean; disposition: 'deleted' | 'deactivated' }> {
    if (actor.id === userId) {
      throw new BadRequestException('You cannot delete your own account');
    }

    const outcome: { disposition: 'deleted' | 'deactivated' } = {
      disposition: 'deleted',
    };

    if (this.prismaService.connectionEnabled) {
      const record = await this.prismaService.authUser.findUnique({
        where: { id: userId },
      });
      if (
        !record ||
        record.tenantId !== actor.tenantId ||
        !isHumanPrincipal(record.principalType)
      ) {
        throw new BadRequestException('User not found');
      }
      if (record.lastLoginAt) {
        throw new BadRequestException(
          'Cannot delete a user who has already logged in. Deactivate them instead.',
        );
      }
      const auditCount = await this.prismaService.authAuditEvent.count({
        where: { actorUserId: userId },
      });
      if (auditCount > 0) {
        throw new BadRequestException(
          'Cannot delete a user who has audit history. Deactivate them instead.',
        );
      }
      await this.userOffboarding.offboardAuthorizedUser(
        actor,
        userId,
        async (transaction) => {
          // Offboarding holds the user row lock. Recheck eligibility after any
          // concurrent login or activity that finished while waiting for it.
          const current = await transaction.authUser.findUnique({ where: { id: userId } });
          if (!current || current.tenantId !== actor.tenantId || !isHumanPrincipal(current.principalType)) {
            throw new BadRequestException('User not found');
          }
          if (current.lastLoginAt) {
            throw new BadRequestException('Cannot delete a user who has already logged in. Deactivate them instead.');
          }
          if (await transaction.authAuditEvent.count({ where: { actorUserId: userId } })) {
            throw new BadRequestException('Cannot delete a user who has audit history. Deactivate them instead.');
          }
          const [grantHistory, ownedConnectorHistory] = await Promise.all([
            transaction.emailConnectorGrant.count({
              where: { tenantId: actor.tenantId, userId },
            }),
            transaction.emailConnector.count({
              where: {
                tenantId: actor.tenantId,
                personalOwnerUserId: userId,
              },
            }),
          ]);
          if (grantHistory > 0 || ownedConnectorHistory > 0) {
            const deactivated = await transaction.authUser.updateMany({
              where: { id: userId, tenantId: actor.tenantId },
              data: {
                isActive: false,
                authorizationEpoch: { increment: 1 },
                inviteToken: null,
                inviteExpiresAt: null,
                passwordHash: null,
              },
            });
            if (deactivated.count !== 1) {
              throw new BadRequestException('User not found');
            }
            await revokeUserApiCredentials(transaction, actor.tenantId, userId);
            outcome.disposition = 'deactivated';
          } else {
            const deleted = await transaction.authUser.deleteMany({
              where: { id: userId, tenantId: actor.tenantId },
            });
            if (deleted.count !== 1) {
              throw new BadRequestException('User not found');
            }
          }
        },
      );
    } else {
      this.requireManagedUser(userId, actor.tenantId);
      await this.userOffboarding.offboardAuthorizedUser(actor, userId);
    }

    const { disposition } = outcome;
    if (disposition === 'deactivated') {
      const retainedUser = this.users.find((user) => user.id === userId);
      if (retainedUser) {
        retainedUser.isActive = false;
        retainedUser.passwordHash = '';
        retainedUser.authorizationEpoch =
          (retainedUser.authorizationEpoch ?? 0) + 1;
      }
    } else {
      this.users = this.users.filter((u) => u.id !== userId);
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action:
        disposition === 'deleted'
          ? 'auth.user_deleted'
          : 'auth.user_deactivated',
      entityType: 'auth_user',
      entityId: userId,
      detail:
        disposition === 'deactivated'
          ? {
              source: 'delete_request',
              reason: 'retained_email_history',
              disposition,
            }
          : { disposition },
    });

    return { ok: true, disposition };
  }

  private requireManagedUser(
    userId: string,
    tenantId?: string,
  ): AuthSeedUserRecord {
    const user = this.users.find((entry) => entry.id === userId);

    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (tenantId !== undefined && user.tenantId !== tenantId) {
      throw new BadRequestException('User not found');
    }

    if (!isHumanPrincipal(user.principalType)) {
      throw new BadRequestException('User not found');
    }

    return user;
  }

  private requireRole(roleCode: string): AuthRoleRecord {
    const role = this.roles.find((entry) => entry.code === roleCode);

    if (!role) {
      throw new BadRequestException('Role not found');
    }

    return role;
  }

  private resolveUserPermissions(roles: string[]): PermissionCode[] {
    return resolvePermissions(roles, this.roles);
  }

  private toManagedUserSummary(user: AuthSeedUserRecord): ManagedUserSummary {
    const summary = toManagedUserSummary({
      id: user.id,
      login: user.login,
      email: user.email ?? null,
      displayName: user.displayName,
      roles: user.roles,
      permissions: user.permissions,
      isActive: user.isActive,
      lastLoginAt: user.lastLoginAt ?? null,
      hasInvitePending: user.hasInvitePending ?? false,
    });
    summary.outOfOffice = user.outOfOffice ?? false;
    summary.outOfOfficeFrom = user.outOfOfficeFrom ?? null;
    summary.outOfOfficeTo = user.outOfOfficeTo ?? null;
    summary.substituteUserId = user.substituteUserId ?? null;
    summary.substituteUserName = this.users.find(candidate => candidate.id === user.substituteUserId
      && candidate.tenantId === user.tenantId && candidate.isActive)?.displayName ?? null;
    return summary;
  }

  async updateMyProfile(
    userId: string,
    input: {
      displayName?: string;
      avatarUrl?: string | null;
      position?: string | null;
      outOfOffice?: boolean;
      outOfOfficeFrom?: string | null;
      outOfOfficeTo?: string | null;
      substituteUserId?: string | null;
    },
  ) {
    const tenantId = this.tenantContextService.getTenantId();
    if (this.prismaService.connectionEnabled) {
      const committed = await this.prismaService.$transaction(async tx => {
        if (!(await lockAuthUserActorFence(tx, tenantId, userId))) throw new UnauthorizedException('User not found or inactive');
        const current = await tx.authUser.findFirstOrThrow({ where: { id: userId, tenantId } });
        if (!current.isActive) throw new UnauthorizedException('User not found or inactive');
        const data: Prisma.AuthUserUpdateInput = {};
        if (input.displayName !== undefined) {
          if (!input.displayName.trim()) throw new BadRequestException('Display name cannot be empty');
          data.displayName = input.displayName.trim();
        }
        if (input.avatarUrl !== undefined) data.avatarUrl = input.avatarUrl;
        if (input.position !== undefined) {
          const value = input.position?.trim() || null;
          if (value !== current.position && await tx.piiAnonymizationLog.findFirst({ where: {
            tenantId, entityTable: 'auth_users', entityId: userId, fieldsErased: { has: 'position' },
          } })) throw new BadRequestException('Erased profile field cannot be restored. Reload the profile.');
          data.position = value;
        }
        if (input.outOfOffice !== undefined) data.outOfOffice = input.outOfOffice;
        if (input.outOfOfficeFrom !== undefined) data.outOfOfficeFrom = input.outOfOfficeFrom ? new Date(input.outOfOfficeFrom) : null;
        if (input.outOfOfficeTo !== undefined) data.outOfOfficeTo = input.outOfOfficeTo ? new Date(input.outOfOfficeTo) : null;
        if (input.substituteUserId !== undefined) data.substituteUserId = input.substituteUserId;
        // Patch only submitted fields; an unrelated edit never persists stale PII.
        return tx.authUser.update({ where: { id: userId }, data });
      });
      await this.refreshIdentityCache(tenantId, userId);
      return { user: toAuthUser(this.mapPersistedUser(committed)) };
    }
    const user = this.requireManagedUser(userId, tenantId);

    if (input.displayName !== undefined) {
      const trimmed = input.displayName.trim();
      if (!trimmed) {
        throw new BadRequestException('Display name cannot be empty');
      }
      user.displayName = trimmed;
    }

    if (input.avatarUrl !== undefined) {
      user.avatarUrl = input.avatarUrl;
    }

    if (input.position !== undefined) {
      user.position = input.position?.trim() || null;
    }

    if (input.outOfOffice !== undefined) {
      user.outOfOffice = input.outOfOffice;
    }
    if (input.outOfOfficeFrom !== undefined) {
      user.outOfOfficeFrom = input.outOfOfficeFrom;
    }
    if (input.outOfOfficeTo !== undefined) {
      user.outOfOfficeTo = input.outOfOfficeTo;
    }
    if (input.substituteUserId !== undefined) {
      user.substituteUserId = input.substituteUserId;
      if (input.substituteUserId) {
        const sub = this.users.find((u) => u.id === input.substituteUserId);
        user.substituteUserName = sub?.displayName ?? null;
      } else {
        user.substituteUserName = null;
      }
    }

    return { user: toAuthUser(user) };
  }

  private toRoleCatalogItem(
    role: AuthRoleRecord,
    tenantId?: string,
  ): RoleCatalogItem {
    const scopedUsers = tenantId
      ? this.users.filter(
          (user) =>
            user.tenantId === tenantId && user.roles.includes(role.code),
        )
      : this.users.filter((user) => user.roles.includes(role.code));

    return {
      code: role.code,
      displayName: role.displayName,
      description: role.description,
      permissions: [...role.permissions],
      isSystem: role.isSystem,
      assignedUsersCount: scopedUsers.length,
    };
  }

  // ── Password reset flow ───────────────────────────────────────────────────

  async requestPasswordReset(email: string): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const matches = await findAuthUsersByConfirmedIdentifier(this.prismaService, email,
      this.deploymentProfile.isSingleCompany ? this.deploymentProfile.selectedTenantId ?? undefined : undefined);
    // No pending recipient or ambiguous cross-tenant guess; existing login may locate
    // an account, but delivery always goes to its current confirmed email.
    if (matches.length !== 1 || !matches[0]?.email) return;
    const current = matches[0];
    this.enqueuePasswordResetDelivery(this.mapPersistedUser(current), await normalizeAuthIdentifier(this.prismaService, current.email!), true);
  }

  async requestPasswordResetForUser(
    userId: string,
    actor: AuthUser,
  ): Promise<{ ok: true }> {
    if (!actor.tenantId) {
      throw new BadRequestException('User not found');
    }
    const user = this.requireManagedUser(userId, actor.tenantId);
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Password reset is currently unavailable');
    }
    const current = await this.prismaService.authUser.findFirst({
      where: {
        id: user.id,
        tenantId: actor.tenantId,
        principalType: 'human',
        isActive: true,
      },
      select: { email: true, inviteToken: true, lastLoginAt: true },
    });
    const email = current?.email ? await normalizeAuthIdentifier(this.prismaService, current.email) : undefined;
    if (!current || (current.inviteToken && !current.lastLoginAt) || !email) {
      throw new BadRequestException(
        'Password reset is unavailable for this user',
      );
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.user_password_reset_requested',
      entityType: 'auth_user',
      entityId: user.id,
      entityLabel: user.login,
    });

    this.enqueuePasswordResetDelivery(user, email, true);
    return { ok: true };
  }

  private enqueuePasswordResetDelivery(
    user: AuthSeedUserRecord,
    normalizedEmail: string,
    verifyCurrentRecipient = false,
  ): void {
    // Keep provider and database latency off the response path. The response
    // acknowledges the reset request, not delivery of the email.
    void this.deliverPasswordReset(
      user,
      normalizedEmail,
      verifyCurrentRecipient,
    ).catch(() => {
      this.logger.error(
        `Password reset delivery failed for ${normalizedEmail}: persistence failure.`,
      );
    });
  }

  private async deliverPasswordReset(
    user: AuthSeedUserRecord,
    normalizedEmail: string,
    verifyCurrentRecipient: boolean,
  ): Promise<void> {
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    const issued = await this.prismaService.$transaction(async (tx) => {
      if (
        !user.tenantId ||
        !(await lockAuthUserActorFence(tx, user.tenantId, user.id))
      )
        return false;
      const current = await tx.authUser.findUnique({ where: { id: user.id } });
      if (
        !current ||
        !current.isActive ||
        current.principalType !== 'human' ||
        current.tenantId !== user.tenantId ||
        (this.deploymentProfile.isSingleCompany &&
          current.tenantId !== this.deploymentProfile.selectedTenantId) ||
        (!current.email || await normalizeAuthIdentifier(tx, current.email) !== normalizedEmail) ||
        (verifyCurrentRecipient && current.inviteToken && !current.lastLoginAt)
      )
        return false;
      await tx.passwordResetToken.create({
        data: {
          userId: current.id,
          userType: 'auth_user',
          token,
          expiresAt,
          recoveryTenantId: current.tenantId,
        },
      });
      return true;
    });
    if (!issued) return;

    const baseUrl = process.env.APP_URL || 'https://app.toplegen.com';
    const resetLink = `${baseUrl}/reset-password?token=${token}`;

    const html = `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
        <h2 style="margin-bottom: 16px;">Password Reset</h2>
        <p>You requested a password reset for your Toplegen account.</p>
        <p>
          <a href="${resetLink}" style="display: inline-block; padding: 12px 24px; background: #0f172a; color: #fff; text-decoration: none; border-radius: 8px; font-weight: 600;">
            Reset password
          </a>
        </p>
        <p style="color: #666; font-size: 14px; margin-top: 16px;">
          This link expires in 1 hour. If you did not request this, you can safely ignore this email.
        </p>
      </div>
    `;

    const accepted = await this.prismaService.$transaction(async tx => {
      if (!user.tenantId || !(await lockAuthUserActorFence(tx, user.tenantId, user.id))) return false;
      const current = await tx.authUser.findFirst({
        where: {
          id: user.id,
          tenantId: user.tenantId,
          principalType: 'human',
          isActive: true,
        },
        select: { email: true, inviteToken: true, lastLoginAt: true },
      });
      if (
        !current ||
        !current.email || await normalizeAuthIdentifier(tx, current.email) !== normalizedEmail ||
        (verifyCurrentRecipient && current.inviteToken && !current.lastLoginAt)
      )
        return false;
      const issuedToken = await tx.passwordResetToken.findUnique({ where: { token } });
      if (!issuedToken || issuedToken.usedAt || issuedToken.expiresAt <= new Date()) return false;
      // Provider deadline (2.5s) is below this transaction's 8s deadline. PII /
      // disable and identity confirmation use the same AuthUser row fence.
      return this.sendTransactionalEmail(normalizedEmail, 'Password Reset — Toplegen', html);
    }, { timeout: 8000, maxWait: 5000 });

    if (accepted) {
      this.logger.log(
        `Password reset email accepted by Resend for ${normalizedEmail}`,
      );
    } else {
      this.logger.warn(
        `Password reset email was not accepted for ${normalizedEmail}`,
      );
    }
  }

  async resetPassword(
    token: string,
    newPassword: string,
    requestLoginRecovery = false,
  ): Promise<{ ok: true; loginRecoveryGrant?: string }> {
    assertNewPassword(newPassword);
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    const resetToken = await this.prismaService.passwordResetToken.findUnique({
      where: { token },
    });

    if (
      !resetToken ||
      resetToken.userType !== 'auth_user' ||
      resetToken.expiresAt < new Date() ||
      resetToken.usedAt !== null
    ) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    const user = await this.prismaService.authUser.findUnique({
      where: { id: resetToken.userId },
    });
    if (
      !user ||
      user.principalType !== 'human' ||
      !user.isActive ||
      (this.deploymentProfile.isSingleCompany &&
        user.tenantId !== this.deploymentProfile.selectedTenantId) ||
      (resetToken.recoveryTenantId &&
        resetToken.recoveryTenantId !== user.tenantId)
    ) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    const newHash = hashPassword(newPassword);
    const result = await this.prismaService.$transaction(
      async (transaction) => {
        const actorLocked = await lockAuthUserActorFence(
          transaction,
          user.tenantId,
          user.id,
        );
        if (!actorLocked) {
          throw new BadRequestException('Invalid or expired reset link');
        }
        const usedAt = new Date();
        const consumed = await transaction.passwordResetToken.updateMany({
          where: {
            id: resetToken.id,
            userId: user.id,
            userType: 'auth_user',
            OR: [
              { recoveryTenantId: null },
              { recoveryTenantId: user.tenantId },
            ],
            usedAt: null,
            expiresAt: { gt: usedAt },
          },
          data: { usedAt },
        });
        if (consumed.count !== 1) {
          throw new BadRequestException('Invalid or expired reset link');
        }

        const updated = await transaction.authUser.updateMany({
          where: {
            id: user.id,
            tenantId: user.tenantId,
            principalType: 'human',
            isActive: true,
          },
          data: {
            passwordHash: newHash,
            authorizationEpoch: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new BadRequestException('Invalid or expired reset link');
        }
        const committed = await transaction.authUser.findUniqueOrThrow({
          where: { id: user.id },
        });
        // A recovered account must cut off tokens and AI connections issued
        // before the reset, not only browser sessions (#34).
        await revokeUserApiCredentials(transaction, user.tenantId, user.id, usedAt);
        // Principal-first serialization includes issuance, so every outstanding
        // older token and grant is invalidated without invalidating new emails.
        await transaction.passwordResetToken.updateMany({
          where: { userId: user.id, userType: 'auth_user' },
          data: { usedAt, recoveryConsumedAt: usedAt },
        });
        const grant = requestLoginRecovery
          ? createLoginRecoveryGrant(
              committed.tenantId,
              committed.authorizationEpoch,
            )
          : null;
        if (grant)
          await transaction.passwordResetToken.update({
            where: { id: resetToken.id },
            data: grant.data,
          });
        return { committed, grant };
      },
    );

    const cached = this.users.find((u) => u.id === result.committed.id);
    if (cached) Object.assign(cached, this.mapPersistedUser(result.committed));

    this.logger.log(`Password reset completed for user ${user.login}`);

    return {
      ok: true,
      ...(result.grant ? { loginRecoveryGrant: result.grant.raw } : {}),
    };
  }

  private async sendTransactionalEmail(
    to: string,
    subject: string,
    html: string,
  ): Promise<boolean> {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM ?? 'noreply@toplegen.com';

    if (!apiKey) {
      this.logger.warn(
        'RESEND_API_KEY not configured — transactional email was not sent.',
      );
      return false;
    }

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      TRANSACTIONAL_EMAIL_TIMEOUT_MS,
    );

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from, to: [to], subject, html }),
        signal: controller.signal,
      });

      if (!res.ok) {
        this.logger.error(
          `Resend email failed (${res.status}): provider rejection.`,
        );
        try {
          await res.body?.cancel();
        } catch {
          controller.abort();
        }
        return false;
      }
      return true;
    } catch {
      this.logger.error(
        controller.signal.aborted
          ? 'Resend email failed: timeout.'
          : 'Resend email failed: network failure.',
      );
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  // ── Invite flow ──────────────────────────────────────────────────────────

  async inviteUser(
    input: InviteUserRequest,
    actor: AuthUser,
  ): Promise<{ inviteUrl: string; user: ManagedUserSummary }> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Database connection required for invites');
    }

    const normalizedEmail = await normalizeAuthIdentifier(this.prismaService, input.email);
    if (!normalizedEmail) throw new BadRequestException('Email is required');

    const tenantId = this.tenantContextService.getTenantId();
    const existing = await this.prismaService.authUser.findFirst({
      where: { tenantId, email: normalizedEmail },
    });
    if (existing)
      throw new BadRequestException('This email is already registered');

    const roles = this.normalizeRoles(input.roles);
    const token = randomUUID();
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72h

    const displayName =
      input.displayName?.trim() ||
      (normalizedEmail.split('@')[0] ?? normalizedEmail);

    const created = await this.prismaService.authUser.create({
      data: {
        id: randomUUID(),
        tenantId,
        login: normalizedEmail,
        email: normalizedEmail,
        displayName,
        passwordHash: null,
        rolesJson: roles,
        permissionsJson: this.resolveUserPermissions(roles),
        isActive: false,
        inviteToken: token,
        inviteExpiresAt: expiresAt,
      },
    }).catch(rethrowIdentityConflict);

    // Sync to in-memory
    const userRecord: AuthSeedUserRecord = {
      id: created.id,
      tenantId,
      login: created.login,
      email: created.email ?? undefined,
      displayName: created.displayName,
      passwordHash: created.passwordHash ?? '',
      roles,
      permissions: this.resolveUserPermissions(roles),
      isActive: false,
      lastLoginAt: null,
      hasInvitePending: true,
    };
    this.users = [...this.users, userRecord].sort((a, b) =>
      a.login.localeCompare(b.login),
    );

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.user_invited',
      entityType: 'auth_user',
      entityId: created.id,
      entityLabel: normalizedEmail,
      detail: { roles },
    });

    // Build per-tenant URL when APP_BASE_DOMAIN is set and tenant has a slug
    const inviteUrl = await this.buildInviteUrl(token, tenantId);

    // Send invite email (fire-and-forget)
    void this.sendTransactionalEmail(
      normalizedEmail,
      'You are invited to Toplegen',
      `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
        <h2 style="color:#0f172a">You've been invited</h2>
        <p style="color:#334155">You have been invited to join <strong>Toplegen</strong>. Click the button below to set your password and get started.</p>
        <p style="margin:24px 0"><a href="${inviteUrl}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600">Accept invitation</a></p>
        <p style="color:#94a3b8;font-size:13px">This link expires in 72 hours. If you did not expect this invitation, you can ignore this email.</p>
      </div>`,
    ).catch(() => {});

    return { inviteUrl, user: this.toManagedUserSummary(userRecord) };
  }

  async getInviteInfo(token: string): Promise<InviteInfoResponse> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Database not available');
    }
    const record = await this.prismaService.authUser.findUnique({
      where: { inviteToken: token },
    });
    if (
      !record ||
      !isHumanPrincipal(record.principalType) ||
      !record.inviteExpiresAt ||
      record.inviteExpiresAt < new Date()
    ) {
      throw new BadRequestException('Invite link is invalid or expired');
    }

    const tenant = await this.prismaService.tenant.findUnique({
      where: { id: record.tenantId },
    });
    return {
      email: record.email ?? '',
      displayName: record.displayName,
      tenantName: tenant?.name ?? 'Toplegen',
    };
  }

  async acceptInvite(
    token: string,
    input: AcceptInviteRequest,
  ): Promise<{ token: string; user: AuthUser }> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Database not available');
    }

    const record = await this.prismaService.authUser.findUnique({
      where: { inviteToken: token },
    });
    if (
      !record ||
      !isHumanPrincipal(record.principalType) ||
      !record.inviteExpiresAt ||
      record.inviteExpiresAt < new Date()
    ) {
      throw new BadRequestException('Invite link is invalid or expired');
    }

    assertNewPassword(input.password);

    const login = await normalizeAuthIdentifier(this.prismaService, input.login);
    if (!login) throw new BadRequestException('Login is required');

    const loginConflict = await this.prismaService.authUser.findFirst({
      where: { tenantId: record.tenantId, login },
    });
    if (loginConflict && loginConflict.id !== record.id)
      throw new BadRequestException('Login already taken');

    const displayName = input.displayName?.trim() || record.displayName;
    const passwordHash = hashPassword(input.password);
    const roles = (record.rolesJson as string[]) ?? [];
    const permissions = this.resolveUserPermissions(roles);

    const updated = await this.prismaService.$transaction(async tx => {
      if (!(await lockAuthUserActorFence(tx, record.tenantId, record.id))) throw new BadRequestException('Invite link is invalid or expired');
      const current = await tx.authUser.findFirst({ where: { id: record.id, tenantId: record.tenantId } });
      if (!current || current.inviteToken !== token || !current.inviteExpiresAt || current.inviteExpiresAt < new Date()
        || !isHumanPrincipal(current.principalType)) throw new BadRequestException('Invite link is invalid or expired');
      return tx.authUser.update({ where: { id: record.id }, data: { login, displayName, passwordHash, isActive: true,
        inviteToken: null, inviteExpiresAt: null, permissionsJson: permissions } });
    }).catch(rethrowIdentityConflict);
    await this.refreshIdentityCache(record.tenantId, record.id);

    const authUser = toAuthUser({
      id: updated.id,
      tenantId: updated.tenantId,
      login: updated.login,
      email: updated.email ?? undefined,
      displayName: updated.displayName,
      passwordHash: updated.passwordHash ?? '',
      roles,
      permissions,
      isActive: true,
      lastLoginAt: null,
    });

    await this.auditService.recordEvent({
      actorUserId: record.id,
      actorLogin: login,
      action: 'auth.invite_accepted',
      entityType: 'auth_user',
      entityId: record.id,
      entityLabel: login,
    });

    return {
      token: this.signToken(authUser, updated.authorizationEpoch),
      user: authUser,
    };
  }

  async resendInvite(
    userId: string,
    actor: AuthUser,
  ): Promise<{ inviteUrl: string }> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Database connection required for invites');
    }

    const record = await this.prismaService.authUser.findUnique({
      where: { id: userId },
    });
    if (
      !record ||
      record.tenantId !== actor.tenantId ||
      !isHumanPrincipal(record.principalType)
    ) {
      throw new BadRequestException('User not found');
    }
    if (record.isActive && record.passwordHash) {
      throw new BadRequestException('User has already accepted their invite');
    }

    const token = randomUUID();
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72h

    await this.prismaService.$transaction(async tx => {
      if (!(await lockAuthUserActorFence(tx, actor.tenantId, userId))) throw new BadRequestException('User not found');
      if (await tx.piiAnonymizationLog.findFirst({ where: { tenantId: actor.tenantId, entityTable: 'auth_users', entityId: userId,
        fieldsErased: { has: 'credentials' } } })) throw new BadRequestException('Erased identity cannot be reinvited');
      await tx.authUser.update({ where: { id: userId }, data: { inviteToken: token, inviteExpiresAt: expiresAt } });
    });

    // Refresh in-memory
    const cached = this.users.find((u) => u.id === userId);
    if (cached) {
      cached.hasInvitePending = true;
    }

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'auth.invite_resent',
      entityType: 'auth_user',
      entityId: userId,
      entityLabel: record.login,
    });

    const inviteUrl = await this.buildInviteUrl(token, record.tenantId);

    // Send invite email (fire-and-forget)
    if (record.email) {
      void this.sendTransactionalEmail(
        record.email,
        'You are invited to Toplegen',
        `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
          <h2 style="color:#0f172a">You've been invited</h2>
          <p style="color:#334155">You have been invited to join <strong>Toplegen</strong>. Click the button below to set your password and get started.</p>
          <p style="margin:24px 0"><a href="${inviteUrl}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600">Accept invitation</a></p>
          <p style="color:#94a3b8;font-size:13px">This link expires in 72 hours. If you did not expect this invitation, you can ignore this email.</p>
        </div>`,
      ).catch(() => {});
    }

    return { inviteUrl };
  }

  private async buildInviteUrl(
    token: string,
    tenantId?: string | null,
  ): Promise<string> {
    let appUrl = process.env.APP_URL ?? 'http://localhost:3000';
    const baseDomain = process.env.APP_BASE_DOMAIN;
    const UUID_RE =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (baseDomain && tenantId && UUID_RE.test(tenantId)) {
      const tenant = await this.prismaService.tenant.findUnique({
        where: { id: tenantId },
      });
      if (tenant?.slug) {
        appUrl = `https://${tenant.slug}.${baseDomain}`;
      }
    }
    return `${appUrl}/invite/${token}`;
  }
}
