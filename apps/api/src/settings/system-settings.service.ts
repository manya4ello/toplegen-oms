import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

const DEFAULTS: Record<string, string> = {
  min_margin_pct: '10',
  price_change_approval_threshold_pct: '5',
};

@Injectable()
export class SystemSettingsService implements OnModuleInit {
  private memoryStore = new Map<string, string>(Object.entries(DEFAULTS));

  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.loadFromDb();
  }

  get(key: string): string | null {
    return this.memoryStore.get(key) ?? DEFAULTS[key] ?? null;
  }

  getAll(): Record<string, string> {
    const result: Record<string, string> = { ...DEFAULTS };
    for (const [k, v] of this.memoryStore.entries()) {
      result[k] = v;
    }
    return result;
  }

  async set(key: string, value: string): Promise<void> {
    this.memoryStore.set(key, value);

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      await this.prismaService.systemSettings.upsert({
        where: { tenantId_key: { tenantId, key } },
        create: { tenantId, key, value },
        update: { value },
      });
    }
  }

  async loadFromDb(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    const tenantId = this.tenantContext.getTenantId();
    const rows = await this.prismaService.systemSettings.findMany({
      where: { tenantId, key: { in: Object.keys(DEFAULTS) } },
    });
    for (const row of rows) {
      this.memoryStore.set(row.key, row.value);
    }
  }
}
