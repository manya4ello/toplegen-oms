import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { TenantContextService } from '../common/tenant-context.service';
import { paginateArray, parsePaginationParams } from '../common/pagination';
import { InventoryService } from '../inventory/inventory.service';
import { InventoryAgentActionsService } from '../inventory/inventory-agent-actions.service';
import { uuid } from '../inventory/inventory-agent-actions.contract';

@Controller('api/v1/inventory')
@UseGuards(AuthGuard, PermissionsGuard)
export class PublicInventoryActionsController {
  constructor(private readonly actions: InventoryAgentActionsService, private readonly inventory: InventoryService,
    private readonly context: TenantContextService) {}

  @Get('capabilities')
  capabilities(@CurrentUser() actor: AuthUser) {
    if (actor.tenantId !== this.context.getTenantId() || actor.portalCompanyId || actor.portalRole || actor.roles.includes('portal'))
      throw new ForbiddenException({ code: 'INVENTORY_ACTION_PRINCIPAL_DENIED' });
    const required: Record<string, PermissionCode[]> = {
      'product.create': ['products.read', 'products.write'],
      'inventory.read': ['inventory.read'],
      'inventory.current_balance': ['products.read', 'inventory.read', 'inventory.write'],
    };
    return { schemaVersion: 1, capabilities: Object.entries(required).map(([kind, permissions]) => ({ kind, supported: true,
      permitted: permissions.every((permission) => actor.permissions.includes(permission)), requiredPermissions: permissions,
      missingPermissions: permissions.filter((permission) => !actor.permissions.includes(permission)) })),
      unsupported: ['historical_receipts_and_issues', 'kit_assembly'],
      workflow: 'prepare_then_explicit_confirm', recoveryTool: 'get_inventory_action',
      tools: ['inventory_capabilities', 'list_products', 'resolve_product', 'list_inventory_balances', 'list_inventory_movements',
        'prepare_inventory_action', 'confirm_inventory_action', 'get_inventory_action'] };
  }

  @Get('balances')
  @RequirePermissions('inventory.read')
  async balances(@CurrentUser() actor: AuthUser, @Query('productId') productId?: string,
    @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    this.actions.requirePermissions(actor, 'inventory.current_balance', false);
    const id = productId === undefined ? undefined : uuid(productId, 'productId');
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const workspace = await this.inventory.getInventoryWorkspace();
    return paginateArray(workspace.balances.filter((row) => !id || row.productId === id), offset, limit);
  }

  @Get('movements')
  @RequirePermissions('inventory.read')
  async movements(@CurrentUser() actor: AuthUser, @Query('productId') productId?: string,
    @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    this.actions.requirePermissions(actor, 'inventory.current_balance', false);
    const id = productId === undefined ? undefined : uuid(productId, 'productId');
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const rows = await this.inventory.listMovements();
    return paginateArray(rows.filter((row) => !id || row.productId === id), offset, limit);
  }

  // The persisted action kind determines the server-side permission check.
  @Post('actions/prepare')
  prepare(@CurrentUser() actor: AuthUser, @Body() body: unknown) { return this.actions.prepare(actor, body); }

  @Post('actions/:actionId/confirm')
  confirm(@CurrentUser() actor: AuthUser, @Param('actionId') actionId: string, @Body() body: unknown) {
    return this.actions.confirm(actor, actionId, body);
  }

  @Get('actions/lookup')
  lookup(@CurrentUser() actor: AuthUser, @Query('kind') kind: string, @Query('operationId') operationId: string,
    @Query('by') by = 'prepare') {
    if (by !== 'prepare' && by !== 'confirm' && by !== 'action') throw new BadRequestException({ code: 'INVENTORY_ACTION_LOOKUP_INVALID' });
    return this.actions.lookup(actor, kind, operationId, by);
  }
}
