import { UseInterceptors } from '@nestjs/common';
import { SupplierTierVisibilityInterceptor } from '../auth/supplier-tier-visibility';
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
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { ProductsService } from './products.service';
import type {
  UpsertProductRequest,
  UpdateProductRequest,
  UpsertSupplierProductLinkRequest,
} from './products.types';
import { parsePaginationParams } from '../common/pagination';

/** Roles that can see cost (procurement) prices */
const COST_VISIBLE_ROLES = new Set(['system_admin', 'director', 'purchaser']);

function stripCostFields<T extends Record<string, unknown>>(
  item: T,
  canSeeCost: boolean,
): T {
  if (canSeeCost) return item;
  const { costPrice: _, costCurrencyCode: __, ...rest } = item;
  return { ...rest, costPrice: null, costCurrencyCode: null } as unknown as T;
}

function applyPriceVisibility(
  data: Record<string, unknown>,
  actor: AuthUser,
): Record<string, unknown> {
  const canSeeCost =
    actor.roles?.some((r) => COST_VISIBLE_ROLES.has(r)) ?? false;

  if (data.items && Array.isArray(data.items)) {
    return {
      ...data,
      items: data.items.map((item: Record<string, unknown>) =>
        stripCostFields(item, canSeeCost),
      ),
    };
  }
  if (data.product && typeof data.product === 'object') {
    return {
      ...data,
      product: stripCostFields(
        data.product as Record<string, unknown>,
        canSeeCost,
      ),
    };
  }
  return data;
}

@Controller('products')
@UseGuards(AuthGuard, PermissionsGuard)
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  @RequirePermissions('products.read')
  async listProducts(
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const result = await this.productsService.listProductPage({
      query: q,
      status,
      sort,
      limit,
      offset,
    });
    return applyPriceVisibility(
      result as unknown as Record<string, unknown>,
      actor,
    );
  }

  /**
   * Bulk fuzzy-match for paste-from-Excel pipelines (FEAT-080). Accepts an
   * array of strings (SKU codes, MPNs, free-form names from Excel cells)
   * and returns a best candidate + 2 runners-up per query.
   */
  @Post('match-bulk')
  @RequirePermissions('products.read')
  matchBulk(@Body() body: { queries: unknown }) {
    if (!Array.isArray(body?.queries)) {
      throw new BadRequestException('queries must be an array of strings');
    }
    const queries = body.queries
      .map((q) => (typeof q === 'string' ? q : ''))
      .filter((q) => q.length > 0)
      .slice(0, 500); // hard cap to avoid abuse
    return this.productsService.matchBulk(queries).then((items) => ({ items }));
  }

  @UseInterceptors(SupplierTierVisibilityInterceptor)
  @Get(':id/workspace')
  @RequirePermissions('products.read')
  async getProductWorkspace(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const workspace = await this.productsService.getProductWorkspace(id, actor);
    return applyPriceVisibility(
      workspace as unknown as Record<string, unknown>,
      actor,
    );
  }

  @Post()
  @RequirePermissions('products.write')
  createProduct(
    @Body() body: UpsertProductRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.productsService.createProduct(body, actor);
  }

  @Patch(':id')
  @RequirePermissions('products.write')
  updateProduct(
    @Param('id') id: string,
    @Body() body: UpdateProductRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.productsService.updateProduct(id, body, actor);
  }

  @UseInterceptors(SupplierTierVisibilityInterceptor)
  @Post(':id/supplier-links')
  @RequirePermissions('products.write')
  createSupplierLink(
    @Param('id') id: string,
    @Body() body: UpsertSupplierProductLinkRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.productsService.createSupplierLink(id, body, actor);
  }

  @UseInterceptors(SupplierTierVisibilityInterceptor)
  @Patch(':id/supplier-links/:supplierCompanyId')
  @RequirePermissions('products.write')
  updateSupplierLink(
    @Param('id') id: string,
    @Param('supplierCompanyId') supplierCompanyId: string,
    @Body() body: UpsertSupplierProductLinkRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.productsService.updateSupplierLink(
      id,
      supplierCompanyId,
      body,
      actor,
    );
  }
}
