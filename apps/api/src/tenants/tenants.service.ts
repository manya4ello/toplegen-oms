import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { TenantRecord, UpdateTenantRequest, CreateTenantInput } from './tenants.types';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { tenantSlugValidationError } from '../common/tenant-slug';

/** Internal shape of a Tenant DB row, including new trial-lifecycle columns.
 *  Used for casts until `prisma generate` is re-run after the migration. */
interface TenantRow {
  id: string;
  name: string;
  slug: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  activeCurrencies: string[];
  plan: string;
  onboardingCompleted: boolean;
  trialEndsAt: Date;
  status: string;
  blockedAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);
  private readonly fallbackTenants = new Map<string, TenantRecord>();

  constructor(
    private readonly prismaService: PrismaService,
    @Optional()
    private readonly deploymentProfile: DeploymentProfileService =
      new DeploymentProfileService(),
  ) {}

  async createTenant(input: CreateTenantInput): Promise<TenantRecord> {
    this.deploymentProfile.assertTenantCreationAvailable();
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Database connection required for tenant registration');
    }

    this.validateSlug(input.slug);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenant = await (this.prismaService.tenant as any).create({
      data: {
        name: input.name.trim(),
        slug: input.slug.trim(),
        country: input.country.trim(),
        defaultLocale: input.defaultLocale.trim(),
        defaultCurrency: input.defaultCurrency.trim(),
        activeCurrencies: this.defaultCurrencies(input.defaultCurrency),
        trialEndsAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
        status: 'trial_active',
        onboardingCompleted: true,
      },
    }) as TenantRow;

    return this.mapTenant(tenant);
  }

  async checkSlugAvailability(slug: string): Promise<{ available: boolean }> {
    try {
      this.validateSlug(slug);
    } catch {
      return { available: false };
    }

    if (!this.prismaService.connectionEnabled) {
      return { available: true };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (this.prismaService.tenant as any).findUnique({
      where: { slug },
    });

    return { available: result === null };
  }

  private validateSlug(slug: string): void {
    const error = tenantSlugValidationError(slug);
    if (error) throw new BadRequestException(error);
  }

  async getTenant(tenantId: string): Promise<TenantRecord> {
    if (!this.prismaService.connectionEnabled) {
      return this.fallbackTenant(tenantId);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenant = await (this.prismaService.tenant as any).findUnique({
      where: { id: tenantId },
    }) as TenantRow | null;

    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    return this.mapTenant(tenant);
  }

  async updateTenant(tenantId: string, input: UpdateTenantRequest): Promise<TenantRecord> {
    if (!this.prismaService.connectionEnabled) {
      if (process.env.PLAYWRIGHT_E2E !== 'true') {
        throw new BadRequestException('Database connection required for tenant update');
      }
      const current = this.fallbackTenant(tenantId);
      const updated: TenantRecord = {
        ...current,
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.country !== undefined ? { country: input.country.trim() } : {}),
        ...(input.defaultLocale !== undefined
          ? { defaultLocale: input.defaultLocale.trim() }
          : {}),
        ...(input.defaultCurrency !== undefined
          ? { defaultCurrency: input.defaultCurrency.trim() }
          : {}),
        ...(input.activeCurrencies !== undefined
          ? { activeCurrencies: [...input.activeCurrencies] }
          : {}),
        ...(input.onboardingCompleted !== undefined
          ? { onboardingCompleted: input.onboardingCompleted }
          : {}),
      };
      this.fallbackTenants.set(tenantId, updated);
      return { ...updated, activeCurrencies: [...updated.activeCurrencies] };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenant = await (this.prismaService.tenant as any).update({
      where: { id: tenantId },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.country !== undefined ? { country: input.country.trim() } : {}),
        ...(input.defaultLocale !== undefined ? { defaultLocale: input.defaultLocale.trim() } : {}),
        ...(input.defaultCurrency !== undefined ? { defaultCurrency: input.defaultCurrency.trim() } : {}),
        ...(input.activeCurrencies !== undefined ? { activeCurrencies: input.activeCurrencies } : {}),
        ...(input.onboardingCompleted !== undefined ? { onboardingCompleted: input.onboardingCompleted } : {}),
      },
    }) as TenantRow;

    return this.mapTenant(tenant);
  }

  private defaultCurrencies(primary: string): string[] {
    const base = ['USD', 'EUR', 'ILS'];
    if (!base.includes(primary)) {
      return [primary, ...base];
    }
    return base;
  }

  private fallbackTenant(tenantId: string): TenantRecord {
    const existing = this.fallbackTenants.get(tenantId);
    if (existing) {
      return { ...existing, activeCurrencies: [...existing.activeCurrencies] };
    }

    const tenant: TenantRecord = {
      id: tenantId,
      name: 'Default',
      slug: '',
      country: 'IL',
      defaultLocale: 'en',
      defaultCurrency: 'USD',
      activeCurrencies: ['USD', 'EUR', 'ILS'],
      plan: 'trial',
      onboardingCompleted: true,
      trialEndsAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
      status: 'trial_active',
      blockedAt: null,
      frozenAt: null,
      createdAt: new Date().toISOString(),
    };
    this.fallbackTenants.set(tenantId, tenant);
    return { ...tenant, activeCurrencies: [...tenant.activeCurrencies] };
  }

  private mapTenant(tenant: {
    id: string;
    name: string;
    slug?: string;
    country: string;
    defaultLocale: string;
    defaultCurrency: string;
    activeCurrencies: string[];
    plan: string;
    onboardingCompleted: boolean;
    trialEndsAt: Date;
    status: string;
    blockedAt: Date | null;
    frozenAt?: Date | null;
    createdAt: Date;
  }): TenantRecord {
    return {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug ?? '',
      country: tenant.country,
      defaultLocale: tenant.defaultLocale,
      defaultCurrency: tenant.defaultCurrency,
      activeCurrencies: tenant.activeCurrencies,
      plan: tenant.plan,
      onboardingCompleted: tenant.onboardingCompleted,
      trialEndsAt: tenant.trialEndsAt.toISOString(),
      status: tenant.status,
      blockedAt: tenant.blockedAt ? tenant.blockedAt.toISOString() : null,
      frozenAt: tenant.frozenAt ? tenant.frozenAt.toISOString() : null,
      createdAt: tenant.createdAt.toISOString(),
    };
  }

  @Cron('0 9 * * *')
  async processExpiredTrials() {
    if (this.deploymentProfile.isSingleCompany) return;
    if (!this.prismaService.connectionEnabled) return;
    const now = new Date();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenantRepo = this.prismaService.tenant as any;

    // Block expired trials
    await tenantRepo.updateMany({
      where: { status: 'trial_active', trialEndsAt: { lt: now } },
      data: { status: 'trial_expired', blockedAt: now },
    });

    // Hard delete tenants blocked > 30 days ago (Phase 1: mark as blocked)
    const deleteThreshold = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    const toDelete = await tenantRepo.findMany({
      where: { status: 'trial_expired', blockedAt: { lt: deleteThreshold } },
      select: { id: true },
    }) as { id: string }[];

    for (const t of toDelete) {
      this.logger.warn(`Purging tenant ${t.id} (trial expired > 30 days ago)`);
      await tenantRepo.update({
        where: { id: t.id },
        data: { status: 'blocked' },
      });
    }
  }
}
