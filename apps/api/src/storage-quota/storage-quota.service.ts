import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AlertsService } from '../alerts/alerts.service';

export interface StorageUsage {
  usedBytes: number;
  quotaBytes: number;
  usedPercent: number;
}

@Injectable()
export class StorageQuotaService {
  private readonly logger = new Logger(StorageQuotaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly alertsService: AlertsService,
  ) {}

  async getUsage(): Promise<StorageUsage> {
    const tenantId = this.tenantContext.getTenantId();
    const tenant = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true, storageQuotaBytes: true },
    });

    const usedBytes = Number(tenant.storageUsedBytes);
    const quotaBytes = Number(tenant.storageQuotaBytes);
    const usedPercent =
      quotaBytes > 0 ? Math.round((usedBytes / quotaBytes) * 10000) / 100 : 0;

    return { usedBytes, quotaBytes, usedPercent };
  }

  async checkAndReserve(fileSize: number): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const tenant = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true, storageQuotaBytes: true, name: true },
    });

    const usedBytes = Number(tenant.storageUsedBytes);
    const quotaBytes = Number(tenant.storageQuotaBytes);
    const newUsed = usedBytes + fileSize;

    if (newUsed > quotaBytes) {
      throw new BadRequestException(
        'Storage quota exceeded. Free up space or contact support.',
      );
    }

    // Increment storage used
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { storageUsedBytes: BigInt(newUsed) },
    });

    await this.notifyIfNearQuota({
      tenantId,
      tenantName: tenant.name,
      usedBytes: newUsed,
      quotaBytes,
    });
  }

  async notifyIfNearQuota(snapshot?: {
    tenantId: string;
    tenantName: string;
    usedBytes: number;
    quotaBytes: number;
  }): Promise<void> {
    let usage = snapshot;
    if (!usage) {
      const tenantId = this.tenantContext.getTenantId();
      const tenant = await this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: {
          storageUsedBytes: true,
          storageQuotaBytes: true,
          name: true,
        },
      });
      usage = {
        tenantId,
        tenantName: tenant.name,
        usedBytes: Number(tenant.storageUsedBytes),
        quotaBytes: Number(tenant.storageQuotaBytes),
      };
    }
    const usedPercent =
      usage.quotaBytes > 0 ? (usage.usedBytes / usage.quotaBytes) * 100 : 0;
    if (usedPercent < 90) return;

    try {
      // AlertsService deduplicates open tenant+category alerts and applies its
      // acknowledged-alert cooldown, so repeated notifications are idempotent.
      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'storage_quota',
        title: 'Storage quota nearly full',
        detail: `Tenant "${usage.tenantName}" has used ${Math.round(usedPercent)}% of storage quota (${this.formatBytes(usage.usedBytes)} / ${this.formatBytes(usage.quotaBytes)}).`,
        entityType: 'tenant',
        entityId: usage.tenantId,
        entityLabel: usage.tenantName,
      });
    } catch (err) {
      this.logger.error(
        `Failed to create storage quota alert: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async release(fileSize: number): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const tenant = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { storageUsedBytes: true },
    });

    const currentUsed = Number(tenant.storageUsedBytes);
    const newUsed = Math.max(0, currentUsed - fileSize);

    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { storageUsedBytes: BigInt(newUsed) },
    });
  }

  private formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
}
