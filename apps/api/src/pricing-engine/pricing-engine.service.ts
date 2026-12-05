import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

export interface PriceWaterfallStep {
  label: string;
  type: 'base' | 'discount' | 'override' | 'floor_check';
  value: number;       // the adjustment (negative = discount)
  runningTotal: number; // price after this step
  detail?: string;
}

export interface PriceCalculationResult {
  msrp: number;
  cost: number | null;
  finalPrice: number;
  marginPct: number | null;
  marginFloorPct: number | null;
  floorBreached: boolean;
  steps: PriceWaterfallStep[];
  currency: string;
}

export interface CalculatePriceInput {
  productId?: string;
  brandName?: string;
  msrp: number;
  msrpCurrency: string;
  cost?: number;
  companyId: string;
  quantity?: number;
  supplierCompanyId?: string;
  overridePrice?: number;
  overrideBy?: string;
  overrideReason?: string;
}

@Injectable()
export class PricingEngineService {
  private readonly logger = new Logger(PricingEngineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async calculatePrice(input: CalculatePriceInput): Promise<PriceCalculationResult> {
    const tenantId = this.tenantContext.getTenantId();
    const steps: PriceWaterfallStep[] = [];
    let runningPrice = input.msrp;

    // Step 1: MSRP base
    steps.push({
      label: 'MSRP',
      type: 'base',
      value: input.msrp,
      runningTotal: runningPrice,
    });

    // Step 2: Resolve company tier discount
    const tierDiscount = await this.resolveTierDiscount(tenantId, input.companyId, input.brandName);
    if (tierDiscount && tierDiscount.discountPct > 0) {
      const discount = runningPrice * (tierDiscount.discountPct / 100);
      runningPrice -= discount;
      steps.push({
        label: `Tier: ${tierDiscount.tierName} (${tierDiscount.discountPct}%)`,
        type: 'discount',
        value: -discount,
        runningTotal: runningPrice,
        detail: tierDiscount.brandMatch ? `Brand: ${tierDiscount.brandMatch}` : 'Default (all brands)',
      });
    }

    // Step 3: Check contract price (overrides tier)
    const contract = await this.resolveContractPrice(tenantId, input.companyId, input.productId, input.brandName);
    if (contract) {
      if (contract.fixedPrice != null) {
        const diff = contract.fixedPrice - runningPrice;
        runningPrice = contract.fixedPrice;
        steps.push({
          label: `Contract: fixed price`,
          type: 'discount',
          value: diff,
          runningTotal: runningPrice,
          detail: contract.notes ?? undefined,
        });
      } else if (contract.discountPct != null) {
        const discount = input.msrp * (contract.discountPct / 100);
        runningPrice = input.msrp - discount; // contract discount is from MSRP, replaces tier
        steps.push({
          label: `Contract: ${contract.discountPct}% from MSRP`,
          type: 'discount',
          value: runningPrice - steps[steps.length - 1]!.runningTotal,
          runningTotal: runningPrice,
          detail: contract.notes ?? undefined,
        });
      }
    }

    // Step 4: Manual override
    if (input.overridePrice != null) {
      const diff = input.overridePrice - runningPrice;
      runningPrice = input.overridePrice;
      steps.push({
        label: `Manual override by ${input.overrideBy ?? 'unknown'}`,
        type: 'override',
        value: diff,
        runningTotal: runningPrice,
        detail: input.overrideReason ?? undefined,
      });
    }

    // Step 5: Margin floor check
    const marginFloorPct = await this.resolveMarginFloor(tenantId, input.supplierCompanyId);
    let floorBreached = false;
    const finalPrice = Math.round(runningPrice * 100) / 100;
    const zeroPriceWithCost = finalPrice === 0 && input.cost != null && input.cost > 0;
    const marginPct = !zeroPriceWithCost && input.cost != null && input.cost > 0
      ? ((runningPrice - input.cost) / runningPrice) * 100
      : null;

    if (marginFloorPct != null && (zeroPriceWithCost || (marginPct != null && marginPct < marginFloorPct))) {
      floorBreached = true;
      steps.push({
        label: `Margin floor: ${marginFloorPct}%`,
        type: 'floor_check',
        value: 0,
        runningTotal: runningPrice,
        detail: marginPct === null
          ? 'Zero selling price with a positive cost. Margin cannot be calculated. Requires approval.'
          : `Actual margin ${marginPct.toFixed(1)}% is below floor ${marginFloorPct}%. Requires approval.`,
      });
    }

    const result: PriceCalculationResult = {
      msrp: input.msrp,
      cost: input.cost ?? null,
      finalPrice,
      marginPct: marginPct != null ? Math.round(marginPct * 10) / 10 : null,
      marginFloorPct: marginFloorPct ?? null,
      floorBreached,
      steps,
      currency: input.msrpCurrency,
    };

    // Log calculation
    await this.logCalculation(tenantId, input, result);

    return result;
  }

  // ── Resolve tier discount: company → tier → brand discount ──────────────

  private async resolveTierDiscount(
    tenantId: string,
    companyId: string,
    brandName?: string,
  ): Promise<{ tierName: string; discountPct: number; brandMatch: string | null } | null> {
    if (!this.prisma.connectionEnabled) return null;

    // Get company's pricing tier — scoped to tenant
    const company = await this.prisma.crmCompany.findFirst({
      where: { id: companyId, tenantId },
      select: { pricingTierId: true },
    });

    if (!company?.pricingTierId) return null;

    const tier = await this.prisma.pricingTier.findUnique({
      where: { id: company.pricingTierId },
      select: { id: true, name: true },
    });
    if (!tier) return null;

    // Look for brand-specific discount first, then wildcard
    const discounts = await this.prisma.brandTierDiscount.findMany({
      where: { tenantId, tierId: tier.id, OR: brandName ? [{ brandName }, { brandName: null }] : [{ brandName: null }] },
      orderBy: { brandName: 'desc' }, // non-null (specific) first
    });

    // Most specific match wins
    const match = brandName
      ? discounts.find((d) => d.brandName === brandName) ?? discounts.find((d) => d.brandName === null)
      : discounts.find((d) => d.brandName === null);

    if (!match) return null;

    return {
      tierName: tier.name,
      discountPct: Number(match.discountPct),
      brandMatch: match.brandName,
    };
  }

  // ── Resolve contract price ──────────────────────────────────────────────

  private async resolveContractPrice(
    tenantId: string,
    companyId: string,
    productId?: string,
    brandName?: string,
  ): Promise<{ fixedPrice: number | null; discountPct: number | null; notes: string | null } | null> {
    if (!this.prisma.connectionEnabled) return null;
    const now = new Date();

    // Most specific first: product → brand → company-wide
    const contracts = await this.prisma.contractPrice.findMany({
      where: {
        tenantId,
        companyId,
        validFrom: { lte: now },
        validUntil: { gte: now },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Priority: productId match > brandName match > no filter
    const match = contracts.find((c) => c.productId && productId && c.productId === productId)
      ?? contracts.find((c) => c.brandName && brandName && c.brandName === brandName)
      ?? contracts.find((c) => !c.productId && !c.brandName);

    if (!match) return null;

    return {
      fixedPrice: match.fixedPrice != null ? Number(match.fixedPrice) : null,
      discountPct: match.discountPct != null ? Number(match.discountPct) : null,
      notes: match.notes,
    };
  }

  // ── Resolve margin floor ────────────────────────────────────────────────

  private async resolveMarginFloor(
    tenantId: string,
    supplierCompanyId?: string,
  ): Promise<number | null> {
    if (!this.prisma.connectionEnabled) return null;

    // Supplier-specific floor takes priority
    if (supplierCompanyId) {
      const supplierFloor = await this.prisma.supplierMarginFloor.findUnique({
        where: { tenantId_supplierCompanyId: { tenantId, supplierCompanyId } },
      });
      if (supplierFloor) return Number(supplierFloor.minMarginPct);
    }

    // Fallback to global tenant floor
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { globalMinMarginPct: true },
    });

    return tenant?.globalMinMarginPct != null ? Number(tenant.globalMinMarginPct) : null;
  }

  // ── Log calculation ─────────────────────────────────────────────────────

  private async logCalculation(
    tenantId: string,
    input: CalculatePriceInput,
    result: PriceCalculationResult,
  ): Promise<void> {
    if (!this.prisma.connectionEnabled) return;
    try {
      await this.prisma.priceCalculationLog.create({
        data: {
          tenantId,
          productId: input.productId ?? null,
          companyId: input.companyId,
          inputMsrp: input.msrp,
          inputCost: input.cost ?? null,
          tierDiscount: result.steps.find((s) => s.label.startsWith('Tier:'))
            ? Math.abs(result.steps.find((s) => s.label.startsWith('Tier:'))!.value)
            : null,
          contractDiscount: result.steps.find((s) => s.label.startsWith('Contract:'))
            ? Math.abs(result.steps.find((s) => s.label.startsWith('Contract:'))!.value)
            : null,
          finalPrice: result.finalPrice,
          marginPct: result.marginPct,
          marginFloorPct: result.marginFloorPct,
          floorBreached: result.floorBreached,
          overridePrice: input.overridePrice ?? null,
          overrideBy: input.overrideBy ?? null,
          overrideReason: input.overrideReason ?? null,
          stepsJson: result.steps as unknown as object,
        },
      });
    } catch (err) {
      this.logger.warn(`Failed to log price calculation: ${err}`);
    }
  }
}
