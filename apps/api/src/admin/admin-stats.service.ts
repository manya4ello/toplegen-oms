import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

export interface AdminHealthResponse {
  status: 'ok';
  timestamp: string;
  tenantCount: number;
  activeUserCount: number;
  recentAuditCount: number;
  dbStatus: 'ok' | 'degraded';
}

// Internal platform admin only — global counts intentional (guarded by InternalAuthGuard)
@Injectable()
export class AdminStatsService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async getHealth(): Promise<AdminHealthResponse> {
    let dbStatus: 'ok' | 'degraded' = 'ok';

    try {
      await this.prismaService.$queryRaw`SELECT 1`;
    } catch {
      dbStatus = 'degraded';
    }

    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // BUG-131/U2: these are deliberately PLATFORM-WIDE counts (internal admin).
    // Run them unscoped so the future global tenant-guard never scopes them to
    // the request's (first-tenant) context. No-op while the guard is off.
    const [tenantCount, activeUserCount, recentAuditCount] =
      await this.tenantContext.runUnscoped(() =>
        Promise.all([
          this.prismaService.tenant.count().catch(() => 0),
          this.prismaService.authUser
            .count({ where: { isActive: true } })
            .catch(() => 0),
          this.prismaService.authAuditEvent
            .count({ where: { createdAt: { gte: since24h } } })
            .catch(() => 0),
        ]),
      );

    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      tenantCount,
      activeUserCount,
      recentAuditCount,
      dbStatus,
    };
  }
}
