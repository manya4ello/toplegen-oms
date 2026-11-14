import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { hashPassword, verifyPassword } from '../auth/auth.seed';
import { LoginLockoutService } from '../auth/login-lockout.service';
import { verifyLoginPassword } from '../auth/login-password-verification';
import type {
  InternalLoginRequest,
  InternalLoginResponse,
  InternalStaffUser,
} from './internal-auth.types';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { assertNewPassword, getNewPasswordPolicyError } from '../auth/password-policy';

interface InternalTokenPayload {
  sub: string;
  login: string;
  displayName: string;
  role: string;
  aud: 'internal';
  /** Missing only on sessions issued before the session-revocation release. */
  authorizationEpoch?: number;
  iat: number;
  exp: number;
}

type VerifiedInternalPrincipal = InternalStaffUser & {
  authorizationEpoch: number;
};

const TOKEN_TTL_SECONDS = 8 * 3600; // 8 hours

@Injectable()
export class InternalAuthService implements OnModuleInit {
  private readonly logger = new Logger(InternalAuthService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly loginLockoutService: LoginLockoutService,
    @Optional()
    private readonly deploymentProfile: DeploymentProfileService =
      new DeploymentProfileService(),
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.deploymentProfile.isSingleCompany) return;
    if (!process.env.INTERNAL_SESSION_SECRET) {
      throw new Error(
        'INTERNAL_SESSION_SECRET environment variable is not set. ' +
          'Generate at least 32 random characters and set this variable before starting the server.',
      );
    }

    const isConnected = await this.prismaService.connectIfConfigured();
    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
  }

  async login(
    req: InternalLoginRequest,
    context?: { ip?: string | null; userAgent?: string | null },
  ): Promise<InternalLoginResponse> {
    const login = req.login.trim().toLowerCase();
    // Prefix the lockout identifier so internal-auth attempts share no bucket
    // with tenant logins — different surfaces, different threat profiles.
    const lockoutId = `internal:${login}`;

    const lock = await this.loginLockoutService.check(lockoutId);
    if (lock.locked) {
      const retrySeconds = lock.retryAt
        ? Math.max(0, Math.ceil((lock.retryAt.getTime() - Date.now()) / 1000))
        : undefined;
      this.logger.warn(
        `Internal login locked for ${login} after ${lock.failures} failures ` +
          `(ip=${context?.ip ?? 'unknown'} retry in ~${retrySeconds ?? '?'}s)`,
      );
      throw new HttpException(
        {
          message: 'Account temporarily locked due to too many failed login attempts. Try again later.',
          code: 'ACCOUNT_LOCKED',
          retryAfterSeconds: retrySeconds,
        },
        HttpStatus.LOCKED,
      );
    }

    const staff = await this.prismaService.internalStaff.findUnique({
      where: { login },
    });

    const passwordOk = verifyLoginPassword(
      req.password,
      staff?.isActive ? staff.passwordHash : undefined,
    );

    if (!passwordOk) {
      await this.loginLockoutService.record({
        identifier: lockoutId,
        userId: staff?.id ?? null,
        ip: context?.ip ?? null,
        userAgent: context?.userAgent ?? null,
        success: false,
      });
      throw new UnauthorizedException('Invalid login or password');
    }

    await this.prismaService.internalStaff.update({
      where: { id: staff!.id },
      data: { lastLoginAt: new Date() },
    });

    await this.loginLockoutService.record({
      identifier: lockoutId,
      userId: staff!.id,
      ip: context?.ip ?? null,
      userAgent: context?.userAgent ?? null,
      success: true,
    });

    const user: InternalStaffUser = {
      id: staff!.id,
      login: staff!.login,
      displayName: staff!.displayName,
      role: staff!.role,
    };

    return {
      token: this.signToken(user, staff!.authorizationEpoch ?? 0),
      user,
    };
  }

  async getCurrentStaff(token: string): Promise<InternalStaffUser> {
    const payload = this.verifyToken(token);

    // BUG-140: re-read the staff record on every request so a deactivated or
    // deleted (fired) staff member loses access immediately instead of keeping a
    // valid token for up to 8h; role is taken from the DB, not the token.
    if (this.prismaService.connectionEnabled) {
      const staff = await this.prismaService.internalStaff.findUnique({
        where: { id: payload.id },
        select: {
          id: true,
          login: true,
          displayName: true,
          role: true,
          isActive: true,
          authorizationEpoch: true,
        },
      });
      if (!staff || !staff.isActive) {
        throw new UnauthorizedException('Staff member not found or inactive');
      }
      if ((staff.authorizationEpoch ?? 0) !== payload.authorizationEpoch) {
        throw new UnauthorizedException('Session security state changed');
      }
      return {
        id: staff.id,
        login: staff.login,
        displayName: staff.displayName,
        role: staff.role,
      };
    }

    return {
      id: payload.id,
      login: payload.login,
      displayName: payload.displayName,
      role: payload.role,
    };
  }

  async updateProfile(
    id: string,
    body: { displayName?: string },
  ): Promise<{ user: InternalStaffUser }> {
    const displayName = body.displayName?.trim();
    if (!displayName) throw new BadRequestException('displayName is required');

    const updated = await this.prismaService.internalStaff.update({
      where: { id },
      data: { displayName },
      select: { id: true, login: true, displayName: true, role: true },
    });

    return {
      user: {
        id: updated.id,
        login: updated.login,
        displayName: updated.displayName,
        role: updated.role,
      },
    };
  }

  async changePassword(
    id: string,
    body: { currentPassword: string; newPassword: string },
  ): Promise<{ ok: true }> {
    const staff = await this.prismaService.internalStaff.findUnique({ where: { id } });
    if (!staff || !staff.passwordHash) throw new UnauthorizedException('Staff member not found');

    if (!verifyPassword(body.currentPassword, staff.passwordHash)) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    assertNewPassword(body.newPassword);

    // Revoke all outstanding internal browser JWTs at their next request.
    // Independent service/API credentials are not represented by this epoch.
    const updated = await this.prismaService.internalStaff.updateMany({
      where: { id, passwordHash: staff.passwordHash },
      data: {
        passwordHash: hashPassword(body.newPassword),
        authorizationEpoch: { increment: 1 },
      },
    });
    if (updated.count !== 1) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    return { ok: true };
  }

  // ── Password reset ─────────────────────────────────────────────────────

  async requestPasswordReset(loginOrEmail: string): Promise<void> {
    const normalized = loginOrEmail.trim().toLowerCase();
    if (!normalized) return;

    // Find by login or email
    const staff = await this.prismaService.internalStaff.findFirst({
      where: {
        OR: [{ login: normalized }, { email: normalized }],
        isActive: true,
      },
    });
    if (!staff) return; // Don't reveal existence

    // Need an email to send the link to
    const emailTo = staff.email ?? (staff.login.includes('@') ? staff.login : null);
    if (!emailTo) return;

    const token = randomBytes(32).toString('hex');
    await this.prismaService.passwordResetToken.create({
      data: {
        id: randomUUID(),
        userId: staff.id,
        userType: 'internal_staff',
        token,
        expiresAt: new Date(Date.now() + 3600_000), // 1 hour
      },
    });

    const baseUrl = process.env.INTERNAL_URL ?? 'https://internal.toplegen.com';
    const resetUrl = `${baseUrl}/internal/reset-password?token=${token}`;

    await this.sendResetEmail(emailTo, resetUrl).catch(() => {});
  }

  async resetPassword(token: string, newPassword: string): Promise<{ ok: boolean }> {
    if (!token) throw new BadRequestException('Invalid token');
    assertNewPassword(newPassword);

    const record = await this.prismaService.passwordResetToken.findUnique({ where: { token } });
    if (!record || record.userType !== 'internal_staff' || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired reset link');
    }

    const usedAt = new Date();
    await this.prismaService.$transaction(async (transaction) => {
      const consumed = await transaction.passwordResetToken.updateMany({
        where: {
          id: record.id,
          userId: record.userId,
          userType: 'internal_staff',
          usedAt: null,
          expiresAt: { gt: usedAt },
        },
        data: { usedAt },
      });
      if (consumed.count !== 1) {
        throw new BadRequestException('Invalid or expired reset link');
      }

      const updated = await transaction.internalStaff.updateMany({
        where: { id: record.userId, isActive: true },
        data: {
          passwordHash: hashPassword(newPassword),
          authorizationEpoch: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new BadRequestException('Invalid or expired reset link');
      }
    });

    return { ok: true };
  }

  private async sendResetEmail(to: string, resetUrl: string): Promise<void> {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) return;

    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM ?? 'noreply@toplegen.com',
        to: [to],
        subject: 'Password Reset — Toplegen Internal',
        html: `<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px">
          <h2 style="color:#0f172a">Reset your password</h2>
          <p style="color:#334155">Click the button below to set a new password for your Toplegen Internal account.</p>
          <p style="margin:24px 0"><a href="${resetUrl}" style="display:inline-block;background:#f59e0b;color:#0f172a;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600">Reset password</a></p>
          <p style="color:#94a3b8;font-size:13px">This link expires in 1 hour. If you didn't request this, ignore this email.</p>
        </div>`,
      }),
    });
  }

  private signToken(
    staff: InternalStaffUser,
    authorizationEpoch = 0,
  ): string {
    const now = Math.floor(Date.now() / 1000);
    const payload: InternalTokenPayload = {
      sub: staff.id,
      login: staff.login,
      displayName: staff.displayName,
      role: staff.role,
      aud: 'internal',
      authorizationEpoch,
      iat: now,
      exp: now + TOKEN_TTL_SECONDS,
    };
    const encodedPayload = this.toBase64Url(JSON.stringify(payload));
    const signature = this.signValue(encodedPayload);
    return `${encodedPayload}.${signature}`;
  }

  private verifyToken(token: string): VerifiedInternalPrincipal {
    const [encodedPayload, signature] = token.split('.');

    if (!encodedPayload || !signature) {
      throw new UnauthorizedException('Invalid token');
    }

    const expectedSignature = this.signValue(encodedPayload);
    const providedBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (
      providedBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(providedBuffer, expectedBuffer)
    ) {
      throw new UnauthorizedException('Invalid token signature');
    }

    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as InternalTokenPayload;

    if (payload.aud !== 'internal') {
      throw new UnauthorizedException('Invalid token audience');
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp !== undefined && payload.exp < nowSec) {
      throw new UnauthorizedException('Token expired');
    }
    if (
      payload.authorizationEpoch !== undefined &&
      (!Number.isInteger(payload.authorizationEpoch) ||
        payload.authorizationEpoch < 0)
    ) {
      throw new UnauthorizedException('Invalid token');
    }

    return {
      id: payload.sub,
      login: payload.login,
      displayName: payload.displayName,
      role: payload.role,
      authorizationEpoch: payload.authorizationEpoch ?? 0,
    };
  }

  private signValue(value: string): string {
    return createHmac('sha256', this.getSecret())
      .update(value)
      .digest('base64url');
  }

  private toBase64Url(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64url');
  }

  private getSecret(): string {
    const secret = process.env.INTERNAL_SESSION_SECRET;
    if (!secret) {
      // onModuleInit already throws; this is a last-resort guard for tests/edge-cases
      throw new Error('INTERNAL_SESSION_SECRET is not set');
    }
    return secret;
  }

  private async seedIfNeeded(): Promise<void> {
    const count = await this.prismaService.internalStaff.count();
    if (count > 0) {
      return;
    }

    const login = (process.env.INTERNAL_ADMIN_LOGIN ?? 'admin@toplegen.com')
      .trim()
      .toLowerCase();
    // Fail closed on first bootstrap: credentials must be supplied out of band,
    // never generated and disclosed through application logs.
    const configuredPassword = process.env.INTERNAL_ADMIN_PASSWORD;
    if (configuredPassword === undefined) {
      throw new Error(
        'INTERNAL_ADMIN_PASSWORD must be configured before creating the first internal administrator.',
      );
    }
    const policyError = getNewPasswordPolicyError(configuredPassword);
    if (policyError) {
      throw new Error(`INTERNAL_ADMIN_PASSWORD is invalid: ${policyError}`);
    }

    await this.prismaService.internalStaff.create({
      data: {
        id: randomUUID(),
        login,
        passwordHash: hashPassword(configuredPassword),
        displayName: 'Toplegen Admin',
        role: 'super_admin',
        isActive: true,
      },
    });

    this.logger.log(
      `Internal staff seeded: default admin "${login}" created from INTERNAL_ADMIN_PASSWORD.`,
    );
  }
}
