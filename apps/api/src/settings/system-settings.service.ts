import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

const DEFAULTS: Record<string, string> = {
  min_margin_pct: '10',
  price_change_approval_threshold_pct: '5',
};

@Injectable()
export class SystemSettingsService implements OnModuleInit {
  private readonly byTenant = new Map<string, Map<string, string>>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    // get() is synchronous in price calculations, so hydrate the supported
    // settings for all tenants before serving requests.
    const rows = await this.prismaService.systemSettings.findMany({
      where: { key: { in: Object.keys(DEFAULTS) } },
      select: { tenantId: true, key: true, value: true },
    });
    for (const row of rows) this.store(row.tenantId).set(row.key, row.value);
  }

  private store(tenantId: string): Map<string, string> {
    let settings = this.byTenant.get(tenantId);
    if (!settings) {
      settings = new Map();
      this.byTenant.set(tenantId, settings);
    }
    return settings;
  }

  get(key: string): string | null {
    return this.byTenant.get(this.tenantContext.getTenantId())?.get(key) ?? DEFAULTS[key] ?? null;
  }

  getAll(): Record<string, string> {
    return { ...DEFAULTS, ...Object.fromEntries(this.byTenant.get(this.tenantContext.getTenantId()) ?? []) };
  }

  async set(key: string, value: string): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    if (this.prismaService.connectionEnabled) {
      await this.prismaService.systemSettings.upsert({
        where: { tenantId_key: { tenantId, key } },
        create: { tenantId, key, value },
        update: { value },
      });
    }
    this.store(tenantId).set(key, value);
  }

  async loadFromDb(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    const tenantId = this.tenantContext.getTenantId();
    const rows = await this.prismaService.systemSettings.findMany({
      where: { tenantId, key: { in: Object.keys(DEFAULTS) } },
    });
    for (const row of rows) {
      this.store(tenantId).set(row.key, row.value);
    }
  }
}
