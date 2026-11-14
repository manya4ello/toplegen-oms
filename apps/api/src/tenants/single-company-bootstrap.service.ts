import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import {
  cloneDefaultAuthRoles,
  areKnownRoles,
  hashPassword,
  resolvePermissions,
} from '../auth/auth.seed';
import { getNewPasswordPolicyError } from '../auth/password-policy';

interface TenantInventoryItem {
  id: string;
  name: string;
  slug: string;
  status: string;
  plan: string;
}

@Injectable()
export class SingleCompanyBootstrapService {
  private readonly logger = new Logger(SingleCompanyBootstrapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly deploymentProfile: DeploymentProfileService,
  ) {}

  async initializeTenant(): Promise<string | null> {
    const profile = this.deploymentProfile.profile;
    if (profile.kind !== 'single_company') return null;

    if (!this.prisma.connectionEnabled) {
      throw new Error(
        'The single_company deployment profile requires an active database connection. Set DATABASE_AUTO_CONNECT=true and verify DATABASE_URL.',
      );
    }

    const tenants = (await this.prisma.tenant.findMany({
      select: { id: true, name: true, slug: true, status: true, plan: true },
      orderBy: { createdAt: 'asc' },
    })) as TenantInventoryItem[];

    if (tenants.length > 1) {
      const inventory = tenants
        .map((tenant) => `${tenant.name} [${tenant.slug}] (${tenant.id})`)
        .join('; ');
      throw new Error(
        `Single-company conversion refused: the database contains ${tenants.length} tenants. Inventory/export and remove every non-selected tenant before retrying. Current inventory: ${inventory}`,
      );
    }

    let tenant = tenants[0];
    if (!tenant) {
      this.readInitialAdministratorConfiguration();
      tenant = (await this.prisma.tenant.create({
        data: {
          ...(profile.tenant.id ? { id: profile.tenant.id } : {}),
          name: profile.tenant.name,
          slug: profile.tenant.slug,
          country: profile.tenant.country,
          defaultLocale: profile.tenant.defaultLocale,
          defaultCurrency: profile.tenant.defaultCurrency,
          activeCurrencies: this.defaultCurrencies(profile.tenant.defaultCurrency),
          plan: 'self_hosted',
          status: 'active',
          trialEndsAt: new Date(0),
          blockedAt: null,
          onboardingCompleted: false,
        },
      })) as TenantInventoryItem;
      this.logger.log(
        `Created single-company tenant ${tenant.name} [${tenant.slug}] (${tenant.id})`,
      );
    } else {
      if (profile.tenant.id && tenant.id !== profile.tenant.id) {
        throw new Error(
          `Single-company conversion refused: SINGLE_COMPANY_TENANT_ID=${profile.tenant.id} does not match the only tenant ${tenant.name} [${tenant.slug}] (${tenant.id}).`,
        );
      }
      if (tenant.slug !== profile.tenant.slug) {
        throw new Error(
          `Single-company conversion refused: SINGLE_COMPANY_TENANT_SLUG=${profile.tenant.slug} does not match the only tenant ${tenant.name} [${tenant.slug}] (${tenant.id}).`,
        );
      }

      if (tenant.status !== 'active' || tenant.plan !== 'self_hosted') {
        tenant = (await this.prisma.tenant.update({
          where: { id: tenant.id },
          data: {
            status: 'active',
            plan: 'self_hosted',
            blockedAt: null,
            trialEndsAt: new Date(0),
          },
        })) as TenantInventoryItem;
      }
      this.logger.log(
        `Resolved single-company tenant ${tenant.name} [${tenant.slug}] (${tenant.id})`,
      );
    }

    this.deploymentProfile.selectTenant(tenant.id);
    return tenant.id;
  }

  async ensureInitialAdministrator(): Promise<boolean> {
    if (!this.deploymentProfile.isSingleCompany) return false;
    const tenantId = this.deploymentProfile.selectedTenantId;
    if (!tenantId) {
      throw new Error('Single-company tenant must be initialized before the administrator');
    }

    const existingUsers = await this.prisma.authUser.count({ where: { tenantId } });
    if (existingUsers > 0) return false;

    const administrator = this.readInitialAdministratorConfiguration();

    await this.prisma.authUser.create({
      data: {
        id: randomUUID(),
        tenantId,
        login: administrator.login,
        email: administrator.email,
        displayName: administrator.displayName,
        passwordHash: hashPassword(administrator.password),
        rolesJson: administrator.roles,
        permissionsJson: administrator.permissions,
        isActive: true,
      },
    });
    this.logger.log(
      `Created initial single-company administrator ${administrator.login}`,
    );
    return true;
  }

  private readInitialAdministratorConfiguration() {
    const login = this.deploymentProfile.env('AUTH_BOOTSTRAP_LOGIN') ?? 'admin';
    const email = this.deploymentProfile.env('AUTH_BOOTSTRAP_EMAIL');
    const displayName =
      this.deploymentProfile.env('AUTH_BOOTSTRAP_NAME') ??
      'Toplegen Administrator';
    const password = this.deploymentProfile.env('AUTH_BOOTSTRAP_PASSWORD');
    const policyError = getNewPasswordPolicyError(password);
    if (
      !password ||
      policyError ||
      password === 'admin123' ||
      password.startsWith('CHANGE_ME')
    ) {
      throw new Error(
        `AUTH_BOOTSTRAP_PASSWORD must be set to a valid new password before the initial single-company administrator can be created${policyError ? `: ${policyError}` : '.'}`,
      );
    }

    const roles = (this.deploymentProfile.env('AUTH_BOOTSTRAP_ROLES') ?? 'system_admin')
      .split(',')
      .map((role) => role.trim())
      .filter(Boolean);
    const roleCatalog = cloneDefaultAuthRoles();
    if (!areKnownRoles(roles, roleCatalog)) {
      throw new Error(
        `AUTH_BOOTSTRAP_ROLES contains an unknown role: ${roles.join(', ')}`,
      );
    }
    const permissions = resolvePermissions(roles, roleCatalog);
    return { login, email, displayName, password, roles, permissions };
  }

  private defaultCurrencies(primary: string): string[] {
    return Array.from(new Set([primary, 'USD', 'EUR', 'ILS']));
  }
}
