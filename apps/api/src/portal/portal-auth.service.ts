import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { hashPassword, verifyPassword } from '../auth/auth.seed';
import { LoginLockoutService } from '../auth/login-lockout.service';
import { verifyLoginPassword } from '../auth/login-password-verification';
import type {
  CreatePortalApiTokenRequest,
  CreatePortalApiTokenResponse,
  PortalApiTokenAuthContext,
  PortalApiTokenSummary,
} from './portal-api-token.types';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { assertNewPassword } from '../auth/password-policy';
import type { Prisma } from '@prisma/client';
import { assertPortalMembershipNotErased, lockActivePortalMembership, lockPortalUserFence } from './portal-user-fence';
import {
  burnLoginRecoveryGrant,
  createLoginRecoveryGrant,
  recoveryMatches,
} from '../auth/login-recovery';

const PORTAL_TOKEN_TTL = 24 * 3600; // 24 hours
const INVITE_TTL_HOURS = 72;
const PORTAL_API_TOKEN_PREFIX = 'tpl_portal_pat_';
const PORTAL_API_TOKEN_DEFAULT_EXPIRY_DAYS = 180;
const PORTAL_API_TOKEN_MAX_EXPIRY_DAYS = 365;
const PORTAL_API_TOKEN_RATE_LIMIT_WINDOW_MS = 60_000;
const PORTAL_API_TOKEN_RATE_LIMIT_MAX = 600;
const PORTAL_API_TOKEN_LAST_USED_FLUSH_MS = 5 * 60_000;

export interface PortalTokenPayload {
  type: 'portal';
  sub: string; // portalUserId
  activeTenantId: string;
  allTenantIds: string[]; // for switcher
  companyId: string | null;
  companyName: string;
  canPlaceOrders: boolean;
  name: string;
  email: string;
  lang: string;
  /** Missing only on browser sessions issued before session revocation shipped. */
  authorizationEpoch?: number;
  iat: number;
  exp: number;
}

export interface PortalPrincipal {
  portalUserId: string;
  activeTenantId: string;
  allTenantIds: string[];
  companyId: string | null;
  companyName: string;
  canPlaceOrders: boolean;
  name: string;
  email: string;
  lang: string;
  /** Internal session claim; API tokens do not carry browser-session epochs. */
  authorizationEpoch?: number;
}

@Injectable()
export class PortalAuthService {
  private readonly logger = new Logger(PortalAuthService.name);
  private readonly portalApiTokenRateLimits = new Map<
    string,
    { windowStart: number; count: number }
  >();
  private readonly portalApiTokenLastUsedFlush = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly loginLockout: LoginLockoutService,
    @Optional()
    private readonly deploymentProfile: DeploymentProfileService =
      new DeploymentProfileService(),
  ) {}

  // ── Login ──────────────────────────────────────────────────────────────────

  async login(
    email: string,
    password: string,
    context?: { ip?: string | null; userAgent?: string | null },
    recoveryGrant?: string,
  ): Promise<{ token: string; tenants: TenantSummary[] }> {
    if (!this.prisma.connectionEnabled) {
      throw new UnauthorizedException('Database not available');
    }

    // BUG-142(б): brute-force lockout for the portal login, mirroring the
    // internal/staff login. Bucket prefixed so portal attempts don't share a
    // counter with internal-auth.
    const recovery = recoveryGrant
      ? await burnLoginRecoveryGrant(this.prisma, recoveryGrant)
      : null;
    const normalizedEmail = email.toLowerCase().trim();
    const lockoutId = `portal:${normalizedEmail}`;
    if (recovery?.userType === 'portal_user' && recovery.recoveryTenantId) {
      const beforeLock = await this.prisma.portalUser.findUnique({
        where: { id: recovery.userId }, select: { passwordHash: true },
      });
      const proof = { hash: beforeLock?.passwordHash, matched: verifyLoginPassword(password, beforeLock?.passwordHash) };
      const result = await this.prisma.$transaction(async (tx) => {
        if (!(await lockPortalUserFence(tx, recovery.userId))) return null;
        const current = await tx.portalUser.findUnique({
          where: { id: recovery.userId },
          include: { tenants: { where: { status: 'active' } } },
        });
        if (
          !current ||
          current.email !== normalizedEmail ||
          !this.allowedMemberships(current.tenants).some(
            (m) => m.tenantId === recovery.recoveryTenantId,
          ) ||
          !recoveryMatches(
            recovery,
            'portal_user',
            current.id,
            recovery.recoveryTenantId!,
            current.authorizationEpoch,
          )
        )
          return null;
        return this.completePasswordLogin(
          current,
          password,
          lockoutId,
          context,
          tx,
          recovery.recoveryTenantId!,
          proof,
        );
      });
      if (result) return result;
    }
    const lock = await this.loginLockout.check(lockoutId);
    if (lock.locked) {
      throw new UnauthorizedException(
        `Too many failed attempts. Try again after ${lock.retryAt?.toISOString() ?? 'a few minutes'}.`,
      );
    }

    const user = await this.prisma.portalUser.findUnique({
      where: { email: normalizedEmail },
      include: { tenants: { where: { status: 'active' } } },
    });

    return this.completePasswordLogin(user, password, lockoutId, context);
  }

  private async completePasswordLogin(
    user: Prisma.PortalUserGetPayload<{ include: { tenants: true } }> | null,
    password: string,
    lockoutId: string,
    context?: { ip?: string | null; userAgent?: string | null },
    transaction?: Prisma.TransactionClient,
    recoveryTenantId?: string,
    checked?: { hash?: string | null; matched: boolean },
  ): Promise<{ token: string; tenants: TenantSummary[] }> {
    if (!user || !user.passwordHash) {
      if (!checked) verifyLoginPassword(password);
      await this.loginLockout.record({
        ...context,
        identifier: lockoutId,
        success: false,
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    const matched = checked ? checked.matched && checked.hash === user.passwordHash
      : verifyLoginPassword(password, user.passwordHash);
    if (!matched) {
      await this.loginLockout.record({
        ...context,
        identifier: lockoutId,
        userId: user.id,
        success: false,
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    await this.loginLockout.record({
      ...context,
      identifier: lockoutId,
      userId: user.id,
      success: true,
    });

    const allowedTenants = this.allowedMemberships(user.tenants);

    if (allowedTenants.length === 0) {
      throw new UnauthorizedException(
        'No active supplier access. Contact your supplier.',
      );
    }

    // Update last login
    await (transaction ?? this.prisma).portalUser
      .update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      })
      .catch(() => undefined);

    const activeMembership = (
      recoveryTenantId
        ? allowedTenants.find((m) => m.tenantId === recoveryTenantId)
        : allowedTenants[0]
    )!;
    const token = this.signToken(
      user,
      activeMembership,
      allowedTenants.map((t) => t.tenantId),
    );

    const tenants: TenantSummary[] = allowedTenants.map((t) => ({
      tenantId: t.tenantId,
      companyName: t.companyName,
      active: t.tenantId === activeMembership.tenantId,
    }));

    return { token, tenants };
  }

  // ── Switch active tenant ───────────────────────────────────────────────────

  async switchTenant(
    principal: PortalPrincipal,
    newTenantId: string,
  ): Promise<{ token: string }> {
    this.deploymentProfile.assertTenantAllowed(newTenantId);
    if (!principal.allTenantIds.includes(newTenantId)) {
      throw new UnauthorizedException('No access to this supplier');
    }

    const user = await this.prisma.portalUser.findUnique({
      where: { id: principal.portalUserId },
      include: { tenants: { where: { status: 'active' } } },
    });

    if (!user) throw new UnauthorizedException('User not found');

    const membership = user.tenants.find((t) => t.tenantId === newTenantId);
    if (!membership)
      throw new UnauthorizedException('No active access to this supplier');

    const token = this.signToken(
      user,
      membership,
      user.tenants.map((t) => t.tenantId),
    );
    return { token };
  }

  // ── Portal API tokens ─────────────────────────────────────────────────────

  async authenticateBearerToken(
    token: string,
  ): Promise<{ principal: PortalPrincipal; auth: PortalApiTokenAuthContext }> {
    if (token.startsWith(PORTAL_API_TOKEN_PREFIX)) {
      const result = await this.authenticatePortalApiToken(token);
      this.deploymentProfile.assertTenantAllowed(
        result.principal.activeTenantId,
      );
      return result;
    }
    const principal = this.verifyToken(token);
    this.deploymentProfile.assertTenantAllowed(principal.activeTenantId);
    if (this.deploymentProfile.isSingleCompany) {
      principal.allTenantIds = [principal.activeTenantId];
    }

    // BUG-140: re-validate the cookie session against the DB on every request so
    // a revoked customer loses access immediately (instead of holding a valid
    // token for ~24h), and canPlaceOrders/company come from the DB, not the token.
    if (this.prisma.connectionEnabled) {
      const membership = await this.findActiveMembership(principal); // throws if revoked/inactive
      if (
        (membership.portalUser.authorizationEpoch ?? 0) !==
        principal.authorizationEpoch
      ) {
        throw new UnauthorizedException('Session security state changed');
      }
      principal.canPlaceOrders = membership.canPlaceOrders;
      principal.companyId = membership.companyId;
      principal.companyName = membership.companyName;
    }

    return {
      principal,
      auth: { source: 'portal_session' },
    };
  }

  async listApiTokens(
    principal: PortalPrincipal,
  ): Promise<{ items: PortalApiTokenSummary[] }> {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for portal API tokens',
      );
    }

    const tokens = await this.prisma.portalApiToken.findMany({
      where: {
        tenantId: principal.activeTenantId,
        portalUserId: principal.portalUserId,
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      items: tokens.map((token) => this.toPortalApiTokenSummary(token)),
    };
  }

  async createApiToken(
    principal: PortalPrincipal,
    input: CreatePortalApiTokenRequest,
  ): Promise<CreatePortalApiTokenResponse> {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for portal API tokens',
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
      input.expiresInDays ?? PORTAL_API_TOKEN_DEFAULT_EXPIRY_DAYS,
    );
    const expiresInDays = Number.isFinite(requestedDays)
      ? Math.min(
          Math.max(1, Math.floor(requestedDays)),
          PORTAL_API_TOKEN_MAX_EXPIRY_DAYS,
        )
      : PORTAL_API_TOKEN_DEFAULT_EXPIRY_DAYS;
    const expiresAt = new Date(
      Date.now() + expiresInDays * 24 * 60 * 60 * 1000,
    );
    const rawToken = this.generatePortalApiToken();
    const prefix = this.getPortalApiTokenDisplayPrefix(rawToken);

    const token = await this.prisma.$transaction(async tx => {
      const membership = await lockActivePortalMembership(tx, principal.activeTenantId, principal.portalUserId);
      if (principal.authorizationEpoch !== undefined && membership.portalUser.authorizationEpoch !== principal.authorizationEpoch) throw new UnauthorizedException('Portal access revoked');
      return tx.portalApiToken.create({
      data: {
        tenantId: membership.tenantId,
        portalUserId: principal.portalUserId,
        name,
        tokenHash: this.hashPortalApiToken(rawToken),
        prefix,
        expiresAt,
      },
      });
    });

    return { token: rawToken, item: this.toPortalApiTokenSummary(token) };
  }

  async revokeApiToken(
    principal: PortalPrincipal,
    tokenId: string,
  ): Promise<{ ok: true }> {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for portal API tokens',
      );
    }

    const existing = await this.prisma.portalApiToken.findFirst({
      where: {
        id: tokenId,
        tenantId: principal.activeTenantId,
        portalUserId: principal.portalUserId,
      },
    });
    if (!existing) {
      throw new BadRequestException('Portal API token not found');
    }
    if (existing.revokedAt) {
      return { ok: true };
    }

    await this.prisma.portalApiToken.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
    });

    return { ok: true };
  }

  async rotateApiToken(
    principal: PortalPrincipal,
    tokenId: string,
  ): Promise<CreatePortalApiTokenResponse> {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for portal API tokens',
      );
    }

    const existing = await this.prisma.portalApiToken.findFirst({
      where: {
        id: tokenId,
        tenantId: principal.activeTenantId,
        portalUserId: principal.portalUserId,
      },
    });
    if (!existing) {
      throw new BadRequestException('Portal API token not found');
    }

    if (!existing.revokedAt) {
      await this.prisma.portalApiToken.update({
        where: { id: existing.id },
        data: { revokedAt: new Date() },
      });
    }

    const remainingMs = existing.expiresAt.getTime() - Date.now();
    const remainingDays = Math.max(
      1,
      Math.min(
        PORTAL_API_TOKEN_MAX_EXPIRY_DAYS,
        Math.ceil(remainingMs / (24 * 60 * 60 * 1000)),
      ),
    );

    return this.createApiToken(principal, {
      name: `${existing.name} (rotated)`.slice(0, 80),
      expiresInDays: remainingDays,
    });
  }

  // ── Invite ─────────────────────────────────────────────────────────────────

  async createInvite(
    tenantId: string,
    companyId: string,
    companyName: string,
    email: string,
    name: string,
    canPlaceOrders: boolean,
    portalUrl: string,
  ): Promise<{ ok: boolean; message: string }> {
    this.deploymentProfile.assertTenantAllowed(tenantId);
    if (!this.prisma.connectionEnabled) {
      return { ok: false, message: 'Database not available' };
    }

    const normalizedEmail = email.toLowerCase().trim();
    const token = randomUUID().replace(/-/g, '');
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3600 * 1000);

    // Resolve once before waiting: a concurrently erased identity must not turn
    // this in-flight invitation into a new account for its former address.
    const initial = await this.prisma.portalUser.findUnique({ where: { email: normalizedEmail } });
    const issued = await this.prisma.$transaction(async tx => {
      const portalUser = initial ?? await tx.portalUser.upsert({
        where: { email: normalizedEmail }, create: { email: normalizedEmail, name, passwordHash: null }, update: {},
      });
      if (!await lockPortalUserFence(tx, portalUser.id)) throw new BadRequestException('Portal identity changed');
      const current = await tx.portalUser.findUniqueOrThrow({ where: { id: portalUser.id } });
      if (current.email !== normalizedEmail || current.email === `erased-${current.id}@invalid.example`) throw new BadRequestException('Portal identity changed');

    // Upsert the tenant membership
    const existing = await tx.portalUserTenant.findUnique({
      where: {
        portalUserId_tenantId: { portalUserId: portalUser.id, tenantId },
      },
    });

    if (existing) await assertPortalMembershipNotErased(tx, tenantId, existing.id);
    if (existing?.status === 'active') return false;

    if (existing) {
      await tx.portalUserTenant.update({
        where: { id: existing.id },
        data: {
          companyId,
          companyName,
          canPlaceOrders,
          inviteToken: token,
          inviteExpiresAt: expiresAt,
          status: 'invited',
        },
      });
    } else {
      await tx.portalUserTenant.create({
        data: {
          portalUserId: portalUser.id,
          tenantId,
          companyId,
          companyName,
          canPlaceOrders,
          status: 'invited',
          inviteToken: token,
          inviteExpiresAt: expiresAt,
        },
      });
    }

      // Existing global names belong to the shared identity. A tenant invitation
      // must not overwrite another tenant's identity using an old form value.
      return true;
    });
    if (!issued) return { ok: false, message: 'User already has active access to this portal.' };

    // Send invite email via Resend
    const inviteLink = `${portalUrl}/portal/invite/${token}`;
    const emailOk = await this.sendTransactionalEmail(
      normalizedEmail,
      `You're invited to the customer portal`,
      `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
        <h2 style="color:#0f172a">You're invited</h2>
        <p style="color:#334155">Hello ${name},</p>
        <p style="color:#334155">You have been invited to access <strong>${companyName}</strong>'s customer portal.</p>
        <p style="margin:24px 0"><a href="${inviteLink}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600">Set up your account</a></p>
        <p style="color:#94a3b8;font-size:13px">This link expires in ${INVITE_TTL_HOURS} hours. If you did not expect this invitation, you can ignore this email.</p>
      </div>`,
    );

    if (!emailOk) {
      // BUG-141: never surface the invite token/link in the API response — it is
      // a bearer credential to set the account password. Leaking it (e.g. when
      // email is unconfigured) let an inviter read it from the UI and accept the
      // invite as the invited email. The link only ever goes out by email.
      this.logger.warn(
        `Portal invite for ${normalizedEmail} created but email delivery failed; link not exposed in response.`,
      );
      return {
        ok: true,
        message:
          'Invite created, but the email could not be sent. Check the email configuration and resend, or contact support.',
      };
    }

    return { ok: true, message: `Invite sent to ${normalizedEmail}` };
  }

  // ── Accept invite ──────────────────────────────────────────────────────────

  async getInviteInfo(
    token: string,
  ): Promise<{ email: string; name: string; companyName: string }> {
    const membership = await this.findValidMembership(token);
    return {
      email: membership.portalUser.email,
      name: membership.portalUser.name,
      companyName: membership.companyName,
    };
  }

  async acceptInvite(
    token: string,
    password: string,
  ): Promise<{ token: string }> {
    const initial = await this.findValidMembership(token);
    const previousHash = initial.portalUser.passwordHash;
    const verified = previousHash ? verifyPassword(password, previousHash) : false;
    if (!previousHash) assertNewPassword(password);
    const newHash = previousHash ? null : hashPassword(password);
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockPortalUserFence(tx, initial.portalUserId)))
        throw new NotFoundException('Invite not found');
      const membership = await this.findValidMembership(token, tx);

      if (membership.portalUserId !== initial.portalUserId || membership.portalUser.passwordHash !== previousHash) {
        throw new UnauthorizedException('Account credentials changed. Retry the invitation.');
      }
      // BUG-141: a PortalUser is GLOBAL (one row per email, shared across every
      // supplier/tenant). Accepting an invite must NEVER overwrite an existing
      // password — otherwise a tenant owner who invites a victim's email could set
      // a new password and seize the victim's account (and switch-tenant to the
      // victim's other suppliers' data).
      if (membership.portalUser.passwordHash) {
        // Returning user: require their EXISTING password to accept; do not change it.
        if (!verified) {
          throw new UnauthorizedException(
            'An account already exists for this email. Enter your existing portal password to accept the invitation.',
          );
        }
        await tx.portalUser.update({
          where: { id: membership.portalUserId },
          data: { lastLoginAt: new Date() },
        });
      } else {
        // First-time setup: set the password the user just chose.
        await tx.portalUser.update({
          where: { id: membership.portalUserId },
          data: {
            passwordHash: newHash,
            lastLoginAt: new Date(),
          },
        });
      }

      await tx.portalUserTenant.update({
        where: { id: membership.id },
        data: {
          status: 'active',
          joinedAt: new Date(),
          inviteToken: null,
          inviteExpiresAt: null,
        },
      });

      // Re-fetch with all active tenants
      const user = await tx.portalUser.findUniqueOrThrow({
        where: { id: membership.portalUserId },
        include: { tenants: { where: { status: 'active' } } },
      });

      const allowedTenants = this.allowedMemberships(user.tenants);
      const activeMembership = allowedTenants.find(
        (t) => t.tenantId === membership.tenantId,
      );
      if (!activeMembership)
        throw new BadRequestException(
          'Membership activation failed. Contact your supplier.',
        );
      const jwt = this.signToken(
        user,
        activeMembership,
        allowedTenants.map((t) => t.tenantId),
      );
      return { token: jwt };
    });
  }

  // ── Token sign / verify ────────────────────────────────────────────────────

  signToken(
    user: {
      id: string;
      email: string;
      name: string;
      authorizationEpoch?: number;
    },
    membership: {
      tenantId: string;
      companyId: string | null;
      companyName: string;
      canPlaceOrders: boolean;
      lang: string;
    },
    allTenantIds: string[],
  ): string {
    const now = Math.floor(Date.now() / 1000);
    const payload: PortalTokenPayload = {
      type: 'portal',
      sub: user.id,
      activeTenantId: membership.tenantId,
      allTenantIds,
      companyId: membership.companyId,
      companyName: membership.companyName,
      canPlaceOrders: membership.canPlaceOrders,
      name: user.name,
      email: user.email,
      lang: membership.lang,
      authorizationEpoch: user.authorizationEpoch ?? 0,
      iat: now,
      exp: now + PORTAL_TOKEN_TTL,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const sig = this.signValue(encoded);
    return `${encoded}.${sig}`;
  }

  verifyToken(token: string): PortalPrincipal {
    const [encoded, sig] = token.split('.');
    if (!encoded || !sig)
      throw new UnauthorizedException('Invalid portal token');

    const expectedSig = this.signValue(encoded);
    if (
      Buffer.from(sig).length !== Buffer.from(expectedSig).length ||
      !timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))
    ) {
      throw new UnauthorizedException('Invalid portal token signature');
    }

    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as PortalTokenPayload;

    if (payload.type !== 'portal')
      throw new UnauthorizedException('Not a portal token');
    if (payload.exp < Math.floor(Date.now() / 1000))
      throw new UnauthorizedException('Portal token expired');

    return {
      portalUserId: payload.sub,
      activeTenantId: payload.activeTenantId,
      allTenantIds: payload.allTenantIds,
      companyId: payload.companyId,
      companyName: payload.companyName,
      canPlaceOrders: payload.canPlaceOrders,
      name: payload.name,
      email: payload.email,
      lang: payload.lang,
      authorizationEpoch: payload.authorizationEpoch ?? 0,
    };
  }

  private async authenticatePortalApiToken(
    token: string,
  ): Promise<{ principal: PortalPrincipal; auth: PortalApiTokenAuthContext }> {
    if (!this.prisma.connectionEnabled) {
      throw new UnauthorizedException(
        'Portal API tokens require database-backed auth',
      );
    }

    const apiToken = await this.prisma.portalApiToken.findUnique({
      where: { tokenHash: this.hashPortalApiToken(token) },
      include: { portalUser: true },
    });

    if (!apiToken || apiToken.revokedAt || apiToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid or expired portal API token');
    }

    const membership = await this.prisma.portalUserTenant.findUnique({
      where: {
        portalUserId_tenantId: {
          portalUserId: apiToken.portalUserId,
          tenantId: apiToken.tenantId,
        },
      },
    });
    if (!membership || membership.status !== 'active') {
      throw new UnauthorizedException('Portal access is inactive');
    }

    this.enforcePortalApiTokenRateLimit(apiToken.id);
    await this.flushPortalApiTokenLastUsed(apiToken.id);

    return {
      principal: {
        portalUserId: apiToken.portalUserId,
        activeTenantId: apiToken.tenantId,
        allTenantIds: [apiToken.tenantId],
        companyId: membership.companyId,
        companyName: membership.companyName,
        canPlaceOrders: membership.canPlaceOrders,
        name: apiToken.portalUser.name,
        email: apiToken.portalUser.email,
        lang: membership.lang,
      },
      auth: {
        source: 'portal_api_token',
        tokenId: apiToken.id,
        tokenName: apiToken.name,
        tokenPrefix: apiToken.prefix,
      },
    };
  }

  private async findActiveMembership(principal: PortalPrincipal) {
    const membership = await this.prisma.portalUserTenant.findUnique({
      where: {
        portalUserId_tenantId: {
          portalUserId: principal.portalUserId,
          tenantId: principal.activeTenantId,
        },
      },
      include: { portalUser: { select: { authorizationEpoch: true } } },
    });
    if (!membership || membership.status !== 'active') {
      throw new UnauthorizedException(
        'No active portal access for this tenant',
      );
    }
    return membership;
  }

  private async flushPortalApiTokenLastUsed(tokenId: string): Promise<void> {
    const now = Date.now();
    const lastFlush = this.portalApiTokenLastUsedFlush.get(tokenId) ?? 0;
    if (now - lastFlush < PORTAL_API_TOKEN_LAST_USED_FLUSH_MS) {
      return;
    }

    this.portalApiTokenLastUsedFlush.set(tokenId, now);
    await this.prisma.portalApiToken.updateMany({
      where: { id: tokenId, revokedAt: null },
      data: { lastUsedAt: new Date(now) },
    });
  }

  private enforcePortalApiTokenRateLimit(tokenId: string): void {
    const now = Date.now();
    const current = this.portalApiTokenRateLimits.get(tokenId);
    if (
      !current ||
      now - current.windowStart >= PORTAL_API_TOKEN_RATE_LIMIT_WINDOW_MS
    ) {
      this.portalApiTokenRateLimits.set(tokenId, {
        windowStart: now,
        count: 1,
      });
      return;
    }

    current.count += 1;
    if (current.count > PORTAL_API_TOKEN_RATE_LIMIT_MAX) {
      throw new HttpException(
        {
          message: 'Portal API token rate limit exceeded',
          code: 'PORTAL_API_TOKEN_RATE_LIMIT_EXCEEDED',
          retryAfterSeconds: Math.ceil(
            (PORTAL_API_TOKEN_RATE_LIMIT_WINDOW_MS -
              (now - current.windowStart)) /
              1000,
          ),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private generatePortalApiToken(): string {
    return `${PORTAL_API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  }

  private hashPortalApiToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  private getPortalApiTokenDisplayPrefix(token: string): string {
    return token.slice(0, 23);
  }

  private toPortalApiTokenSummary(token: {
    id: string;
    name: string;
    prefix: string;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date;
    revokedAt: Date | null;
  }): PortalApiTokenSummary {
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

  // ── Internal ───────────────────────────────────────────────────────────────

  private async findValidMembership(
    token: string,
    database: Prisma.TransactionClient = this.prisma,
  ) {
    const membership = await database.portalUserTenant.findUnique({
      where: { inviteToken: token },
      include: { portalUser: true },
    });

    if (!membership) throw new NotFoundException('Invite not found');
    this.deploymentProfile.assertTenantAllowed(membership.tenantId);
    if (membership.status !== 'invited')
      throw new BadRequestException('Invite already used');
    if (membership.inviteExpiresAt && membership.inviteExpiresAt < new Date()) {
      throw new BadRequestException(
        'Invite link has expired. Ask your supplier to resend.',
      );
    }

    return membership;
  }

  private allowedMemberships<T extends { tenantId: string }>(
    memberships: T[],
  ): T[] {
    if (!this.deploymentProfile.isSingleCompany) return memberships;
    return memberships.filter(
      (membership) =>
        membership.tenantId === this.deploymentProfile.selectedTenantId,
    );
  }

  // ── Password reset ─────────────────────────────────────────────────────

  async requestPasswordReset(email: string): Promise<void> {
    if (!this.prisma.connectionEnabled) return;
    const normalized = email.trim().toLowerCase();
    if (!normalized) return;

    const user = await this.prisma.portalUser.findUnique({
      where: { email: normalized },
    });
    if (!user) return; // Don't reveal existence

    const token = randomBytes(32).toString('hex');
    const issued = await this.prisma.$transaction(async (tx) => {
      if (!(await lockPortalUserFence(tx, user.id))) return false;
      const current = await tx.portalUser.findUnique({
        where: { id: user.id },
        include: { tenants: { where: { status: 'active' } } },
      });
      const scope = current && this.allowedMemberships(current.tenants)[0];
      if (
        !current ||
        current.email !== normalized ||
        !current.passwordHash ||
        !scope
      )
        return false;
      await tx.passwordResetToken.create({
        data: {
          id: randomUUID(),
          userId: current.id,
          userType: 'portal_user',
          token,
          expiresAt: new Date(Date.now() + 3600_000),
          recoveryTenantId: scope.tenantId,
        },
      });
      return true;
    });
    if (!issued) return;

    const baseUrl = process.env.PORTAL_URL ?? 'https://portal.toplegen.com';
    const resetUrl = `${baseUrl}/portal/reset-password?token=${token}`;

    await this.sendTransactionalEmail(
      normalized,
      'Password Reset — Toplegen Portal',
      `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
        <h2 style="color:#0f172a">Reset your password</h2>
        <p style="color:#334155">Click the button below to set a new password for your Toplegen Portal account.</p>
        <p style="margin:24px 0"><a href="${resetUrl}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600">Reset password</a></p>
        <p style="color:#94a3b8;font-size:13px">This link expires in 1 hour. If you didn't request this, ignore this email.</p>
      </div>`,
    ).catch(() => {});
  }

  async resetPassword(
    token: string,
    newPassword: string,
    requestLoginRecovery = false,
  ): Promise<{ ok: boolean; loginRecoveryGrant?: string }> {
    if (!token) throw new BadRequestException('Invalid token');
    assertNewPassword(newPassword);

    const record = await this.prisma.passwordResetToken.findUnique({
      where: { token },
    });
    if (
      !record ||
      record.userType !== 'portal_user' ||
      record.usedAt ||
      record.expiresAt < new Date()
    ) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    const newHash = hashPassword(newPassword);
    const grant = await this.prisma.$transaction(async (transaction) => {
      if (!(await lockPortalUserFence(transaction, record.userId))) {
        throw new BadRequestException('Invalid or expired reset link');
      }
      const current = await transaction.portalUser.findUnique({
        where: { id: record.userId },
        include: { tenants: { where: { status: 'active' } } },
      });
      const allowed = current ? this.allowedMemberships(current.tenants) : [];
      const scope = record.recoveryTenantId
        ? allowed.find((m) => m.tenantId === record.recoveryTenantId)
        : allowed[0];
      if (!current?.passwordHash || !scope)
        throw new BadRequestException('Invalid or expired reset link');
      const usedAt = new Date();
      const consumed = await transaction.passwordResetToken.updateMany({
        where: {
          id: record.id,
          userId: record.userId,
          userType: 'portal_user',
          usedAt: null,
          expiresAt: { gt: usedAt },
        },
        data: { usedAt },
      });
      if (consumed.count !== 1) {
        throw new BadRequestException('Invalid or expired reset link');
      }

      const updated = await transaction.portalUser.updateMany({
        where: { id: record.userId },
        data: {
          passwordHash: newHash,
          authorizationEpoch: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new BadRequestException('Invalid or expired reset link');
      }
      const committed = await transaction.portalUser.findUniqueOrThrow({
        where: { id: record.userId },
      });
      await transaction.passwordResetToken.updateMany({
        where: { userId: record.userId, userType: 'portal_user' },
        data: { usedAt, recoveryConsumedAt: usedAt },
      });
      const recovery = requestLoginRecovery
        ? createLoginRecoveryGrant(scope.tenantId, committed.authorizationEpoch)
        : null;
      if (recovery)
        await transaction.passwordResetToken.update({
          where: { id: record.id },
          data: recovery.data,
        });
      return recovery;
    });

    return { ok: true, ...(grant ? { loginRecoveryGrant: grant.raw } : {}) };
  }

  private async sendTransactionalEmail(
    to: string,
    subject: string,
    html: string,
  ): Promise<boolean> {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      this.logger.warn('RESEND_API_KEY not configured — skipping email');
      return false;
    }

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM ?? 'noreply@toplegen.com',
          to: [to],
          subject,
          html,
        }),
      });

      if (!res.ok) {
        const body = await res.text();
        this.logger.error(`Resend failed (${res.status}): ${body}`);
        return false;
      }

      return true;
    } catch (err) {
      this.logger.error(
        `Resend error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private signValue(value: string): string {
    const secret = process.env.AUTH_SESSION_SECRET;
    if (!secret) throw new Error('AUTH_SESSION_SECRET not set');
    return createHmac('sha256', `portal:${secret}`)
      .update(value)
      .digest('base64url');
  }
}

export interface TenantSummary {
  tenantId: string;
  companyName: string;
  active: boolean;
}
