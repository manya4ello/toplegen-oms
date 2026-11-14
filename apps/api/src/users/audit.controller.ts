import { Controller, Get, OnModuleInit, Param, Query, UseGuards } from '@nestjs/common';
import { InternalAuthGuard } from '../internal-auth/internal-auth.guard';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from './audit.service';

// Actions that staff on the internal portal is allowed to see.
// Everything else is tenant business data and must be hidden.
const PLATFORM_ACTION_PREFIXES = [
  'auth.',           // login, logout, password change
  'user.',           // user management
  'tenant.',         // tenant lifecycle
  'admin.',          // admin actions
  'internal.',       // internal staff actions
  'settings.',       // platform settings
  'agent.skill',     // AI skill invocations (no business data in action name)
];

@Controller('audit-events')
export class AuditController implements OnModuleInit {
  private tenantNames = new Map<string, string>();

  constructor(
    private readonly auditService: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.prisma.connectionEnabled) return;
    try {
      const tenants = await this.prisma.tenant.findMany({ select: { id: true, name: true } });
      for (const t of tenants) this.tenantNames.set(t.id, t.name);
    } catch { /* ignore */ }
  }

  @Get()
  @UseGuards(InternalAuthGuard)
  async listEvents(
    @Query('limit') limitRaw?: string,
    @Query('scope') scope?: string,
  ) {
    const limit = limitRaw ? Math.min(Math.max(1, Number(limitRaw) || 100), 200) : 100;
    const allEvents = await this.auditService.listEvents(500);

    // Default scope for internal portal: platform-only (no tenant business data)
    const events = scope !== 'all'
      ? allEvents.filter((e) => PLATFORM_ACTION_PREFIXES.some((prefix) => e.action.startsWith(prefix)))
      : allEvents;

    const items = events.slice(0, limit).map((e) => ({
      ...e,
      tenantName: this.tenantNames.get(e.tenantId) ?? (e.tenantId === 'default' ? 'Default' : null),
    }));

    return { items };
  }

  @Get('entity/:entityType/:entityId')
  @UseGuards(InternalAuthGuard)
  async listEntityEvents(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
  ) {
    const events = await this.auditService.listEntityEvents(entityType, entityId);
    return {
      items: events.map((e) => ({
        ...e,
        tenantName: this.tenantNames.get(e.tenantId) ?? null,
      })),
    };
  }
}
