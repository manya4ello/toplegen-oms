import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { LandedCostService } from './landed-cost.service';
import type { CreateLandedCostEntryRequest } from './landed-cost.types';

@Controller('landed-cost')
@UseGuards(AuthGuard, PermissionsGuard)
export class LandedCostController {
  constructor(private readonly landedCostService: LandedCostService) {}

  // Fix 2: dynamic RBAC — required permission depends on entityType.
  // FEAT-069: also requires pricing.cost.read since the response surfaces
  // raw landed-cost numbers that fall under the §5.5 "cost" gate.
  @Get(':entityType/:entityId')
  getLandedCostSummary(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const required = entityType === 'shipment' ? 'shipment.read' : 'purchase_order.read';
    if (!actor.permissions.includes(required)) {
      throw new ForbiddenException();
    }
    if (!actor.permissions.includes('pricing.cost.read')) {
      throw new ForbiddenException('Missing permission: pricing.cost.read');
    }
    return this.landedCostService.getLandedCostSummary(
      entityType as 'shipment' | 'purchase_order',
      entityId,
    );
  }

  @Post()
  @RequirePermissions('landed_cost.manage')
  addEntry(
    @Body() body: CreateLandedCostEntryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.landedCostService.addEntry(body, actor, operationKey);
  }

  @Delete(':entryId')
  @RequirePermissions('landed_cost.manage')
  deleteEntry(
    @Param('entryId') entryId: string,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    return this.landedCostService.deleteEntry(entryId, actor, operationKey);
  }
}
