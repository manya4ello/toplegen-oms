import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { InventoryService } from './inventory.service';
import { InventoryWriteOptionsService } from './inventory-write-options.service';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { applySort } from '../common/sort';
import type { CreateManualMovementRequest } from './inventory.types';
import { LogisticsMovementService } from '../logistics/logistics-movement.service';
import type { AllocateInventoryRequest } from '../logistics/logistics.types';
import type { DispositionRequest } from './quarantine-disposition';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MOVEMENT_SORT_FIELDS = {
  movementNo: (m: { movementNo: string }) => m.movementNo,
  type: (m: { movementType: string }) => m.movementType,
  movementType: (m: { movementType: string }) => m.movementType,
  product: (m: { productName: string }) => m.productName,
  productName: (m: { productName: string }) => m.productName,
  qty: (m: { quantity: number }) => m.quantity,
  quantity: (m: { quantity: number }) => m.quantity,
  at: (m: { effectiveAt: string }) => m.effectiveAt,
  effectiveAt: (m: { effectiveAt: string }) => m.effectiveAt,
};

/**
 * Which customer received a particular unit is not ordinary stock data.
 *
 * A movement carries the sales order it belongs to, and until now that link was
 * disclosed to anyone holding `inventory.read` — eight of ten roles, including
 * the accountant and the technologist, neither of whom may open a sales order.
 * FEAT-041 sharpened it: with the register searchable by serial number, "which
 * customer got this unit" became one query for people who cannot see customer
 * orders at all.
 *
 * Only the customer link is withheld. The shipment and purchase-order links are
 * left alone deliberately: a logistician needs them to receive and dispatch,
 * and widening this into a general rule would take away part of their job to
 * close somebody else's hole.
 */
function withoutUnpermittedTrace<T extends { linkedSalesOrder: unknown }>(
  workspace: T,
  actor: AuthUser,
): T {
  if (actor.permissions?.includes('sales_order.read')) return workspace;
  return { ...workspace, linkedSalesOrder: null };
}

@Controller('inventory-movements')
@UseGuards(AuthGuard, PermissionsGuard)
export class InventoryController {
  constructor(
    private readonly inventoryService: InventoryService,
    private readonly logisticsMovementService: LogisticsMovementService,
    private readonly writeOptions: InventoryWriteOptionsService,
  ) {}

  @Get('product-options')
  @RequirePermissions('inventory.read', 'inventory.write')
  productOptions(@Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.writeOptions.productOptions(limit, offset);
  }

  @Get('allocation-options')
  @RequirePermissions('inventory.read', 'inventory.write')
  allocationOptions(@Query('productId') productId?: string,
    @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    if (!UUID_PATTERN.test(productId ?? '')) throw new BadRequestException('Product is required');
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.writeOptions.allocationOptions(productId!, limit, offset);
  }

  @Get()
  @RequirePermissions('inventory.read')
  async listMovements(
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.inventoryService.listMovements(q);
    return paginateArray(
      applySort(items, sort, MOVEMENT_SORT_FIELDS),
      offset,
      limit,
    );
  }

  // Writing off stock destroys value, and until now it asked for the same
  // permission as looking at a list. Eight of ten roles hold `inventory.read`,
  // so a sales manager or a technologist could write off any quantity of
  // anything. The neighbouring allocation route had already borrowed
  // `shipment.write` to stand in for a warehouse write, which works only while
  // the two role sets happen to coincide — give a forwarder `shipment.write`
  // and they can empty the warehouse. Both now ask for the permission that
  // says what it means.
  @Post()
  @RequirePermissions('inventory.read', 'inventory.write')
  createManualMovement(
    @Body() body: CreateManualMovementRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!body.productName?.trim())
      throw new BadRequestException('Product name is required');
    // BUG-212: a correction that names no product cannot correct anything. The
    // form used to send a free-text name only, so every manual movement landed
    // under an empty identifier and moved no balance at all.
    if (!UUID_PATTERN.test(body.productId ?? ''))
      throw new BadRequestException('Product is required');
    const VALID_TYPES = ['manual_adjustment', 'write_off', 'stock_count'];
    if (!VALID_TYPES.includes(body.movementType))
      throw new BadRequestException(
        `Invalid type. Allowed: ${VALID_TYPES.join(', ')}`,
      );
    if (body.movementType === 'stock_count') {
      if (
        typeof body.countedQuantity !== 'number' ||
        !Number.isFinite(body.countedQuantity) ||
        body.countedQuantity < 0
      )
        throw new BadRequestException(
          'A stock count must state the counted quantity',
        );
    } else {
      if (!body.quantity || body.quantity <= 0)
        throw new BadRequestException('Quantity must be > 0');
      if (
        body.movementType === 'manual_adjustment' &&
        body.direction !== 'increase' &&
        body.direction !== 'decrease'
      )
        throw new BadRequestException(
          'An adjustment must say whether it adds or removes stock',
        );
    }
    return this.inventoryService.createManualMovement(body, actor);
  }

  @Post('allocations')
  @RequirePermissions('inventory.read', 'inventory.write')
  allocateInventory(
    @Body() body: AllocateInventoryRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.logisticsMovementService.allocateInventory(
      body,
      actor,
      idempotencyKey,
    );
  }

  @Get('workspace')
  @RequirePermissions('inventory.read')
  async getInventoryWorkspace(
    @Query('q') q?: string,
    @Query('sort') sort?: string,
  ) {
    const ws = await this.inventoryService.getInventoryWorkspace(q);
    return {
      ...ws,
      movements: applySort(ws.movements, sort, MOVEMENT_SORT_FIELDS),
    };
  }

  @Post(':id/dispositions')
  @RequirePermissions('inventory.read', 'inventory.write', 'inventory.dispose_quarantine')
  disposeQuarantine(@Param('id') id: string, @Body() body: DispositionRequest, @CurrentUser() actor: AuthUser) {
    return this.inventoryService.disposeQuarantine(id, body, actor);
  }

  @Get(':id/workspace')
  @RequirePermissions('inventory.read')
  async getMovementWorkspace(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const workspace = await this.inventoryService.getMovementWorkspace(id);
    return withoutUnpermittedTrace(workspace, actor);
  }
}
