import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PricingEngineService, type CalculatePriceInput } from './pricing-engine.service';
import { randomUUID } from 'node:crypto';

const PRICING_ROLES = new Set(['system_admin', 'director', 'commercial_director']);

@Controller('pricing-engine')
@UseGuards(AuthGuard, PermissionsGuard)
export class PricingEngineController {
  constructor(
    private readonly engine: PricingEngineService,
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  // ── Price calculation ───────────────────────────────────────────────────

  @Post('calculate')
  @RequirePermissions('quotation.read')
  calculate(@Body() body: CalculatePriceInput) {
    if (!body.msrp || !body.companyId) throw new BadRequestException('msrp and companyId required');
    return this.engine.calculatePrice(body);
  }

  // ── Contours + Tiers (read: all, write: com.dir/dir/admin) ────────────

  @Get('contours')
  @RequirePermissions('settings.read')
  async getContours() {
    const tenantId = this.tenantContext.getTenantId();
    const contours = await this.prisma.pricingContour.findMany({
      where: { tenantId },
      include: { tiers: { orderBy: { sortOrder: 'asc' } } },
    });
    return { contours };
  }

  @Post('contours/:code/tiers')
  @RequirePermissions('settings.manage')
  async createTier(
    @Param('code') code: string,
    @Body() body: { name: string; sortOrder?: number },
    @CurrentUser() actor: AuthUser,
  ) {
    this.requirePricingRole(actor);
    const tenantId = this.tenantContext.getTenantId();
    let contour = await this.prisma.pricingContour.findUnique({
      where: { tenantId_code: { tenantId, code } },
    });
    if (!contour) {
      contour = await this.prisma.pricingContour.create({
        data: { id: randomUUID(), tenantId, code, name: code === 'dealer' ? 'Dealers' : 'Clients' },
      });
    }
    const tier = await this.prisma.pricingTier.create({
      data: { id: randomUUID(), contourId: contour.id, name: body.name.trim(), sortOrder: body.sortOrder ?? 0 },
    });
    return tier;
  }

  @Delete('tiers/:tierId')
  @RequirePermissions('settings.manage')
  async deleteTier(@Param('tierId') tierId: string, @CurrentUser() actor: AuthUser) {
    this.requirePricingRole(actor);
    const tenantId = this.tenantContext.getTenantId();
    // Verify tier belongs to this tenant's contour before deleting
    const tier = await this.prisma.pricingTier.findUnique({
      where: { id: tierId },
      include: { contour: { select: { tenantId: true } } },
    });
    if (!tier || tier.contour.tenantId !== tenantId) {
      throw new BadRequestException('Tier not found');
    }
    await this.prisma.pricingTier.delete({ where: { id: tierId } });
    return { ok: true };
  }

  // ── Brand × Tier discount matrix ──────────────────────────────────────

  @Get('brand-discounts')
  @RequirePermissions('settings.read')
  async getBrandDiscounts() {
    const tenantId = this.tenantContext.getTenantId();
    const items = await this.prisma.brandTierDiscount.findMany({
      where: { tenantId },
      include: { tier: { include: { contour: true } } },
      orderBy: [{ tier: { contour: { code: 'asc' } } }, { tier: { sortOrder: 'asc' } }, { brandName: 'asc' }],
    });
    return { items };
  }

  @Put('brand-discounts')
  @RequirePermissions('settings.manage')
  async upsertBrandDiscount(
    @Body() body: { tierId: string; brandName: string | null; discountPct: number },
    @CurrentUser() actor: AuthUser,
  ) {
    this.requirePricingRole(actor);
    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prisma.brandTierDiscount.findFirst({
      where: { tenantId, tierId: body.tierId, brandName: body.brandName },
    });
    if (existing) {
      return this.prisma.brandTierDiscount.update({
        where: { id: existing.id },
        data: { discountPct: body.discountPct, updatedBy: actor.login },
      });
    }
    return this.prisma.brandTierDiscount.create({
      data: {
        id: randomUUID(),
        tenantId,
        tierId: body.tierId,
        brandName: body.brandName,
        discountPct: body.discountPct,
        updatedBy: actor.login,
      },
    });
  }

  // ── Margin floors ─────────────────────────────────────────────────────

  @Get('margin-floors')
  @RequirePermissions('settings.read')
  async getMarginFloors(@CurrentUser() actor: AuthUser) {
    // Only com.dir/dir/admin/accountant can see actual floor values
    const canSee = actor.roles?.some((r) => PRICING_ROLES.has(r) || r === 'accountant') ?? false;
    if (!canSee) return { global: null, suppliers: [] };

    const tenantId = this.tenantContext.getTenantId();
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { globalMinMarginPct: true } });
    const suppliers = await this.prisma.supplierMarginFloor.findMany({ where: { tenantId } });
    return {
      global: tenant?.globalMinMarginPct != null ? Number(tenant.globalMinMarginPct) : null,
      suppliers: suppliers.map((s) => ({
        supplierCompanyId: s.supplierCompanyId,
        minMarginPct: Number(s.minMarginPct),
      })),
    };
  }

  @Put('margin-floors/global')
  @RequirePermissions('settings.manage')
  async setGlobalFloor(
    @Body() body: { minMarginPct: number },
    @CurrentUser() actor: AuthUser,
  ) {
    this.requirePricingRole(actor);
    const tenantId = this.tenantContext.getTenantId();
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { globalMinMarginPct: body.minMarginPct },
    });
    return { ok: true, minMarginPct: body.minMarginPct };
  }

  @Put('margin-floors/supplier')
  @RequirePermissions('settings.manage')
  async setSupplierFloor(
    @Body() body: { supplierCompanyId: string; minMarginPct: number },
    @CurrentUser() actor: AuthUser,
  ) {
    this.requirePricingRole(actor);
    const tenantId = this.tenantContext.getTenantId();
    await this.prisma.supplierMarginFloor.upsert({
      where: { tenantId_supplierCompanyId: { tenantId, supplierCompanyId: body.supplierCompanyId } },
      update: { minMarginPct: body.minMarginPct, updatedBy: actor.login },
      create: {
        id: randomUUID(),
        tenantId,
        supplierCompanyId: body.supplierCompanyId,
        minMarginPct: body.minMarginPct,
        updatedBy: actor.login,
      },
    });
    return { ok: true };
  }

  // ── Contract prices ───────────────────────────────────────────────────

  @Get('contracts/:companyId')
  @RequirePermissions('quotation.read')
  async getContracts(@Param('companyId') companyId: string) {
    const tenantId = this.tenantContext.getTenantId();
    const items = await this.prisma.contractPrice.findMany({
      where: { tenantId, companyId },
      orderBy: { createdAt: 'desc' },
    });
    return { items };
  }

  @Post('contracts')
  @RequirePermissions('settings.manage')
  async createContract(
    @Body() body: {
      companyId: string;
      productId?: string;
      brandName?: string;
      discountPct?: number;
      fixedPrice?: number;
      fixedCurrency?: string;
      validFrom: string;
      validUntil: string;
      notes?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    this.requirePricingRole(actor);
    const tenantId = this.tenantContext.getTenantId();
    return this.prisma.contractPrice.create({
      data: {
        id: randomUUID(),
        tenantId,
        companyId: body.companyId,
        productId: body.productId ?? null,
        brandName: body.brandName ?? null,
        discountPct: body.discountPct ?? null,
        fixedPrice: body.fixedPrice ?? null,
        fixedCurrency: body.fixedCurrency ?? null,
        validFrom: new Date(body.validFrom),
        validUntil: new Date(body.validUntil),
        notes: body.notes ?? null,
        createdBy: actor.login,
      },
    });
  }

  private requirePricingRole(actor: AuthUser) {
    if (!actor.roles?.some((r) => PRICING_ROLES.has(r))) {
      throw new BadRequestException('Only Commercial Director, General Manager or Admin can manage pricing');
    }
  }
}
