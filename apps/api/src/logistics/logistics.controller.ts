import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { LogisticsService } from './logistics.service';
import { LogisticsMovementService } from './logistics-movement.service';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { applySort } from '../common/sort';
import { IdempotencyService } from '../common/idempotency.service';
import type {
  RegisterShipmentExecutionRequest,
  CreateNormalizedShipmentRequest,
  RegisterShipmentDiscrepancyRequest,
  ResolveShipmentDiscrepancyRequest,
  ScanShipmentReceiptRequest,
  UpdateShipmentLoadBucketRequest,
  UpdateShipmentLoadHoldRequest,
  UpdateShipmentLoadPriorityRequest,
  UpdateShipmentStatusRequest,
} from './logistics.types';

const SHIPMENT_SORT_FIELDS = {
  shipmentNo: (s: { shipmentNo: string }) => s.shipmentNo,
  status: (s: { status: string }) => s.status,
  route: (s: { routeLabel: string }) => s.routeLabel,
  routeLabel: (s: { routeLabel: string }) => s.routeLabel,
  eta: (s: { etaDate: string | null }) => s.etaDate,
  etaDate: (s: { etaDate: string | null }) => s.etaDate,
  owner: (s: { logisticsOwner: string }) => s.logisticsOwner,
  trackingRef: (s: { trackingRef: string }) => s.trackingRef,
};

@Controller('shipments')
@UseGuards(AuthGuard, PermissionsGuard)
export class LogisticsController {
  constructor(
    private readonly logisticsService: LogisticsService,
    private readonly movementService: LogisticsMovementService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Get()
  @RequirePermissions('shipment.read')
  async listShipments(
    @Query('q') q?: string,
    @Query('direction') directionRaw?: string,
    @Query('companyId') companyId?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const direction =
      directionRaw === 'incoming' || directionRaw === 'outgoing'
        ? directionRaw
        : undefined;
    const items = await this.logisticsService.listShipments(
      q,
      direction,
      companyId,
      actor,
    );
    return paginateArray(
      applySort(items, sort, SHIPMENT_SORT_FIELDS),
      offset,
      limit,
    );
  }

  @Post()
  @RequirePermissions('shipment.write')
  createShipment(
    @Body()
    body: {
      direction: 'incoming' | 'outgoing';
      linkedPurchaseOrderId?: string;
      linkedSalesOrderId?: string;
      routeLabel?: string;
      logisticsOwner?: string;
      carrierName?: string;
      trackingRef?: string;
      etaDate?: string;
      fromLocation?: string;
      toLocation?: string;
      mode?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.createShipment(body, actor);
  }

  @Post('from-purchase-order/:purchaseOrderId')
  @RequirePermissions('shipment.write', 'tasks.write')
  async createInboundShipment(
    @Param('purchaseOrderId') purchaseOrderId: string,
    @Body() body: CreateNormalizedShipmentRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    const workspace = await this.movementService.createInboundShipment(
      purchaseOrderId,
      body,
      actor,
      idempotencyKey,
    );
    this.logisticsService.invalidateTenantCache();
    return workspace;
  }

  @Post('from-sales-order/:salesOrderId')
  @RequirePermissions('shipment.write', 'tasks.write')
  async createOutboundShipment(
    @Param('salesOrderId') salesOrderId: string,
    @Body() body: CreateNormalizedShipmentRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    const workspace = await this.movementService.createOutboundShipment(
      salesOrderId,
      body,
      actor,
      idempotencyKey,
    );
    this.logisticsService.invalidateTenantCache();
    return workspace;
  }

  @Get(':id/workspace')
  @RequirePermissions('shipment.read')
  async getShipmentWorkspace(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return (
      (await this.movementService.getWorkspaceOrNull(id, actor)) ??
      this.logisticsService.getShipmentWorkspace(id, actor)
    );
  }

  @Get(':id/customer-channels')
  @RequirePermissions('shipment.read')
  async listCustomerChannels(@Param('id') id: string) {
    return { items: await this.logisticsService.listCustomerChannels(id) };
  }

  @Patch(':id/bill-of-lading')
  @RequirePermissions('shipment.write')
  updateBillOfLading(
    @Param('id') id: string,
    @Body()
    body: {
      billOfLadingNo?: string;
      vesselName?: string;
      voyageNo?: string;
      portOfLoading?: string;
      portOfDischarge?: string;
      containerNo?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.updateBillOfLading(id, body, actor);
  }

  @Post(':id/notify-customer')
  @RequirePermissions('shipment.write')
  notifyCustomer(
    @Param('id') id: string,
    @Body() body: { channelIds?: string[]; message?: string; senderIdentityId?: string },
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-shipment-notification-expected-tenant-id') expectedTenantId: string | undefined,
    @Headers('x-shipment-notification-expected-user-id') expectedUserId: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    const expectedOwner = this.notificationExpectedOwner(actor, expectedTenantId, expectedUserId);
    return this.idempotencyService
      .run(
        {
          tenantId: actor.tenantId,
          userId: actor.id,
          key: idempotencyKey,
          method: 'POST',
          path: `/shipments/${id}/notify-customer`,
          requestBody: body,
        },
        () =>
          this.logisticsService.notifyCustomer(
            id,
            body,
            actor,
            idempotencyKey,
            expectedOwner,
          ),
      )
      .then((result) => result.response);
  }

  @Post(':id/notify-customer/outcome')
  @RequirePermissions('shipment.write')
  findNotificationOutcome(
    @Param('id') id: string,
    @Body() body: { channelIds: string[]; message?: string; senderIdentityId?: string },
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-shipment-notification-expected-tenant-id') expectedTenantId: string | undefined,
    @Headers('x-shipment-notification-expected-user-id') expectedUserId: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    const expectedOwner = this.notificationExpectedOwner(actor, expectedTenantId, expectedUserId);
    return this.logisticsService.findCustomerNotificationOutcome(
      id, body, actor, idempotencyKey ?? '', expectedOwner,
    );
  }

  private notificationExpectedOwner(
    actor: AuthUser,
    tenantId?: string,
    userId?: string,
  ): { tenantId: string; userId: string } | undefined {
    if (Boolean(tenantId) !== Boolean(userId)) {
      throw new BadRequestException('Both expected notification owner headers are required together');
    }
    if (!tenantId || !userId) return undefined;
    if (tenantId !== actor.tenantId || userId !== actor.id) {
      throw new ForbiddenException('Shipment notification operation owner changed');
    }
    return { tenantId, userId };
  }

  @Post(':id/status')
  @RequirePermissions('shipment.write')
  async updateShipmentStatus(
    @Param('id') id: string,
    @Body() body: UpdateShipmentStatusRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (await this.movementService.isNormalizedShipment(id)) {
      if (body.status !== 'closed') {
        throw new BadRequestException(
          'Normalized shipment status is derived from quantity movements; only closure is manual',
        );
      }
      return this.movementService.closeShipment(
        id,
        body.expectedRevision,
        actor,
        idempotencyKey,
      );
    }
    return this.logisticsService.updateShipmentStatus(id, body, actor);
  }

  @Post(':id/receipt')
  @RequirePermissions('shipment.write')
  async registerReceipt(
    @Param('id') id: string,
    @Body() body: RegisterShipmentExecutionRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (await this.movementService.isNormalizedShipment(id)) {
      return this.movementService.registerReceipt(id, body, actor, idempotencyKey);
    }
    return this.logisticsService.registerReceipt(id, body, actor);
  }

  @Post(':id/scan-receipt')
  @RequirePermissions('shipment.write')
  scanReceipt(
    @Param('id') id: string,
    @Body() body: ScanShipmentReceiptRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.scanReceipt(id, body, actor);
  }

  @Post(':id/dispatch')
  @RequirePermissions('shipment.write')
  async registerDispatch(
    @Param('id') id: string,
    @Body() body: RegisterShipmentExecutionRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (await this.movementService.isNormalizedShipment(id)) {
      return this.movementService.registerDispatch(id, body, actor, idempotencyKey);
    }
    return this.logisticsService.registerDispatch(id, body, actor);
  }

  @Post(':id/delivery')
  @RequirePermissions('shipment.write')
  async registerDelivery(
    @Param('id') id: string,
    @Body() body: RegisterShipmentExecutionRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (await this.movementService.isNormalizedShipment(id)) {
      return this.movementService.registerDelivery(id, body, actor, idempotencyKey);
    }
    return this.logisticsService.registerDelivery(id, body, actor, idempotencyKey);
  }

  @Post(':id/hold-load')
  @RequirePermissions('shipment.write')
  async holdLoad(
    @Param('id') id: string,
    @Body() body: UpdateShipmentLoadHoldRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (await this.movementService.isNormalizedShipment(id)) {
      return this.movementService.holdLine(id, body, actor, idempotencyKey);
    }
    return this.logisticsService.holdLoad(id, body, actor);
  }

  @Post(':id/release-load')
  @RequirePermissions('shipment.write')
  async releaseLoad(
    @Param('id') id: string,
    @Body() body: UpdateShipmentLoadHoldRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (await this.movementService.isNormalizedShipment(id)) {
      return this.movementService.releaseLine(id, body, actor, idempotencyKey);
    }
    return this.logisticsService.releaseLoad(id, body, actor);
  }

  @Post(':id/discrepancies')
  @RequirePermissions('shipment.write', 'tasks.write')
  reportDiscrepancy(
    @Param('id') id: string,
    @Body() body: RegisterShipmentDiscrepancyRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.movementService.reportDiscrepancy(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Post(':id/discrepancies/:discrepancyId/resolve')
  @RequirePermissions('shipment.write', 'tasks.write')
  resolveDiscrepancy(
    @Param('id') id: string,
    @Param('discrepancyId') discrepancyId: string,
    @Body() body: ResolveShipmentDiscrepancyRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.movementService.resolveDiscrepancy(
      id,
      discrepancyId,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Post(':id/load-priority')
  @RequirePermissions('shipment.write')
  updateLoadPriority(
    @Param('id') id: string,
    @Body() body: UpdateShipmentLoadPriorityRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.updateLoadPriority(id, body, actor);
  }

  @Post(':id/load-bucket')
  @RequirePermissions('shipment.write')
  updateLoadBucket(
    @Param('id') id: string,
    @Body() body: UpdateShipmentLoadBucketRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.updateLoadBucket(id, body, actor);
  }

  @Post(':id/packaging')
  @RequirePermissions('shipment.write')
  addPackagingUnit(
    @Param('id') id: string,
    @Body()
    body: {
      type: string;
      label: string;
      markings?: string;
      weightKg?: number;
      lengthCm?: number;
      widthCm?: number;
      heightCm?: number;
      parentId?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.addPackagingUnit(id, body, actor);
  }

  @Delete(':id/packaging/:unitId')
  @RequirePermissions('shipment.write')
  removePackagingUnit(
    @Param('id') id: string,
    @Param('unitId') unitId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsService.removePackagingUnit(id, unitId, actor);
  }
}
