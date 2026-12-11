import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { InternalAuthGuard } from '../internal-auth/internal-auth.guard';
import { CurrentInternalUser } from '../internal-auth/current-internal-user.decorator';
import type { InternalStaffUser } from '../internal-auth/internal-auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { SupportService } from './support.service';
import { applySort } from '../common/sort';

const SUPPORT_SORT_FIELDS = {
  ticketNo: (t: { ticketNo: string }) => t.ticketNo,
  subject: (t: { subject: string }) => t.subject,
  status: (t: { status: string }) => t.status,
  priority: (t: { priority: string }) => t.priority,
  msgs: (t: { messageCount: number }) => t.messageCount,
  updated: (t: { updatedAt: string | Date }) =>
    typeof t.updatedAt === 'string' ? t.updatedAt : t.updatedAt.toISOString(),
  updatedAt: (t: { updatedAt: string | Date }) =>
    typeof t.updatedAt === 'string' ? t.updatedAt : t.updatedAt.toISOString(),
};

// ── Tenant-side: /support/tickets ──────────────────────────────────────────

@Controller('support/tickets')
@UseGuards(AuthGuard, PermissionsGuard)
export class SupportTenantController {
  constructor(
    private readonly support: SupportService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get()
  @RequirePermissions('dashboard.read')
  async list(
    @CurrentUser() actor: AuthUser,
    @Query('status') status?: string,
    @Query('sort') sort?: string,
    @Query('q') q?: string,
  ) {
    const result = await this.support.listTickets(
      {
        tenantId: this.tenantContext.getTenantId(),
        createdById: actor.id,
        status,
        q,
      },
      actor.id,
      'tenant',
    );
    return {
      ...result,
      items: applySort(result.items, sort, SUPPORT_SORT_FIELDS),
    };
  }

  @Post()
  @RequirePermissions('dashboard.read')
  create(
    @CurrentUser() actor: AuthUser,
    @Body()
    body: {
      subject: string;
      description?: string;
      priority?: string;
      category?: string;
    },
  ) {
    if (!body.subject?.trim())
      throw new BadRequestException('Subject is required');
    return this.support.createTicket(
      this.tenantContext.getTenantId(),
      { id: actor.id, name: actor.displayName || actor.login, role: 'tenant' },
      body,
    );
  }

  @Get(':id')
  @RequirePermissions('dashboard.read')
  get(@Param('id') id: string) {
    return this.support.getTicket(
      id,
      'tenant',
      this.tenantContext.getTenantId(),
    );
  }

  @Post(':id/read')
  @RequirePermissions('dashboard.read')
  markRead(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.support.markRead(id, actor.id);
  }

  @Post(':id/messages')
  @RequirePermissions('dashboard.read')
  reply(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Body() body: { body: string },
  ) {
    if (!body.body?.trim())
      throw new BadRequestException('Message body is required');
    return this.support.addMessage(
      id,
      { id: actor.id, name: actor.displayName || actor.login, role: 'tenant' },
      body.body,
      false,
      this.tenantContext.getTenantId(),
    );
  }
}

// ── Internal staff-side: /admin/tickets ─────────────────────────────────────

@Controller('admin/tickets')
@UseGuards(InternalAuthGuard)
export class SupportInternalController {
  constructor(private readonly support: SupportService) {}

  @Get()
  list(
    @CurrentInternalUser() actor: InternalStaffUser,
    @Query('status') status?: string,
    @Query('tenantId') tenantId?: string,
    @Query('assignedToId') assignedToId?: string,
    @Query('priority') priority?: string,
    @Query('category') category?: string,
  ) {
    return this.support.listTickets(
      { status, tenantId, assignedToId, priority, category },
      actor.id,
      'staff',
    );
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.support.getTicket(id, 'staff');
  }

  @Post(':id/read')
  markRead(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    return this.support.markRead(id, actor.id);
  }

  @Post(':id/messages')
  reply(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
    @Body() body: { body: string; isInternal?: boolean },
  ) {
    if (!body.body?.trim())
      throw new BadRequestException('Message body is required');
    return this.support.addMessage(
      id,
      { id: actor.id, name: actor.displayName, role: 'staff' },
      body.body,
      body.isInternal ?? false,
    );
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body()
    body: {
      status?: string;
      priority?: string;
      assignedToId?: string;
      assignedToName?: string;
    },
  ) {
    return this.support.updateTicket(id, body);
  }
}
