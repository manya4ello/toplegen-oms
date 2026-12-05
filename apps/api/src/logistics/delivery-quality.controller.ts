import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { DeliveryQualityService } from './delivery-quality.service';

@Controller('sales-orders')
@UseGuards(AuthGuard, PermissionsGuard)
export class DeliveryCommitmentsController {
  constructor(private readonly service: DeliveryQualityService) {}
  @Get(':id/delivery-commitments')
  @RequirePermissions('sales_order.read')
  list(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.service.order(id, actor);
  }

  @Post(':id/delivery-commitments')
  @RequirePermissions('sales_order.read', 'sales_order.manage')
  commit(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.service.commit(id, body, actor);
  }
}

@Controller('shipments')
@UseGuards(AuthGuard, PermissionsGuard)
export class ShipmentQualityController {
  constructor(private readonly service: DeliveryQualityService) {}
  @Get(':id/delivery-quality')
  @RequirePermissions('shipment.read')
  getQuality(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.service.shipment(id, actor);
  }

  @Post(':id/line-releases')
  @RequirePermissions('shipment.read', 'shipment.write', 'shipment.authorize_release')
  authorize(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.service.release(id, body, actor);
  }

  @Post(':id/delivery-proofs')
  @RequirePermissions('shipment.read', 'shipment.write')
  captureProof(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.service.prove(id, body, actor);
  }
}

@Controller('reports')
@UseGuards(AuthGuard, PermissionsGuard)
export class DeliveryPerformanceController {
  constructor(private readonly service: DeliveryQualityService) {}
  @Get('delivery-performance')
  @RequirePermissions('dashboard.read', 'tasks.oversee', 'sales_order.read', 'shipment.read')
  getPerformance(@Query('from') from: string, @Query('to') to: string, @CurrentUser() actor: AuthUser) {
    return this.service.performance(from, to, actor);
  }
}
