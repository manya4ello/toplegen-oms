import { BadRequestException, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { HandoffsService } from './handoffs.service';
import type { HandoffEntityType } from './handoffs.types';

const ENTITY_TYPES: HandoffEntityType[] = [
  'rfq',
  'quotation',
  'sales_order',
  'supplier_inquiry',
  'purchase_order',
  'task',
  'claim',
];

@Controller('handoffs')
@UseGuards(AuthGuard, PermissionsGuard)
export class HandoffsController {
  constructor(private readonly handoffsService: HandoffsService) {}

  @Get('pending')
  @RequirePermissions('dashboard.read')
  getMyPending(@CurrentUser() actor: AuthUser) {
    return this.handoffsService.getMyWorkspace(actor);
  }

  @Get()
  @RequirePermissions('dashboard.read')
  getForEntity(
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
  ) {
    if (!entityType || !entityId) {
      throw new BadRequestException('entityType and entityId are required');
    }
    if (!ENTITY_TYPES.includes(entityType as HandoffEntityType)) {
      throw new BadRequestException(`Invalid entityType: ${entityType}`);
    }
    return this.handoffsService.listForEntity(entityType as HandoffEntityType, entityId);
  }

  @Post(':id/accept')
  @RequirePermissions('dashboard.read')
  accept(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.handoffsService.acceptHandoff(id, actor);
  }
}
