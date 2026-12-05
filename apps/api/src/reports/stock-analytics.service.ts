import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { CurrenciesService } from '../currencies/currencies.service';
import {
  TradeAnalyticsService,
  parseDate,
  type AnalyticsQuery,
} from './trade-analytics.service';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { stockAnalytics } from './stock-analytics';
@Injectable()
export class StockAnalyticsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ctx: TenantContextService,
    private readonly fx: CurrenciesService,
    private readonly trade: TradeAnalyticsService,
  ) {}
  async read(actor: AuthUser, query: AnalyticsQuery) {
    const tenantId = this.ctx.getTenantId();
    if (
      actor.tenantId !== tenantId ||
      actor.portalCompanyId ||
      actor.portalRole ||
      actor.principalType === 'service' ||
      !actor.permissions.includes('inventory.read') ||
      !actor.permissions.includes('pricing.cost.read')
    )
      throw new ForbiddenException();
    const today = new Date().toISOString().slice(0, 10),
      asOf = parseDate(query.asOf ?? today),
      limit = new Date(asOf + 'T23:59:59.999Z');
    const dormant = Number(query.dormant ?? 180),
      window = Number(query.window ?? 90);
    if (
      asOf > today ||
      ![dormant, window].every(
        (v) => Number.isSafeInteger(v) && v >= 1 && v <= 3660,
      )
    )
      throw new BadRequestException('Invalid inventory period');
    const moves = await this.db.logInventoryMovement.findMany({
      where: { tenantId, effectiveAt: { lte: limit } },
      orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        productId: true,
        productName: true,
        uom: true,
        movementType: true,
        effectiveAt: true,
        quantity: true,
        fromBucket: true,
        toBucket: true,
        purchaseOrderLineId: true,
      },
    });
    const ids = [...new Set(moves.map((m) => m.productId))].filter((s) =>
      /^[a-f0-9-]{36}$/i.test(s),
    );
    const [catalog, poLines] = await Promise.all([
      this.db.catalogProduct.findMany({
        where: { tenantId, id: { in: ids } },
        select: {
          id: true,
          brandName: true,
          categoryName: true,
          supplierLinks: {
            where: {
              supplierCompany: { tenantId },
              AND: [
                {
                  OR: [
                    { effectiveFrom: null },
                    { effectiveFrom: { lte: limit } },
                  ],
                },
                {
                  OR: [
                    { effectiveUntil: null },
                    { effectiveUntil: { gte: new Date(asOf) } },
                  ],
                },
              ],
              leadTimeDays: { not: null },
            },
            orderBy: [{ preferredFlag: 'desc' }, { id: 'asc' }],
            take: 1,
            select: { leadTimeDays: true },
          },
        },
      }),
      this.db.procPurchaseOrderLine.findMany({
        where: {
          tenantId,
          id: {
            in: [...new Set(moves.flatMap((m) => m.purchaseOrderLineId ?? []))],
          },
        },
        select: { id: true, unitCost: true, uom: true, currencyCode: true },
      }),
    ]);
    const prices = new Map(poLines.map((l) => [l.id, l])),
      rates = await this.fx.reportRatesToIls(
        [...new Set(poLines.map((l) => l.currencyCode))],
        asOf,
      );
    const available =
      asOf === today &&
      actor.permissions.includes('purchase_order.read') &&
      companyVisibilityWhere(actor).managerUserId === undefined;
    const open = available ? new Map<string, Prisma.Decimal | null>() : null;
    if (open)
      for (const row of await this.trade.outstandingPurchases(actor)) {
        if (!row.productId) continue;
        const key = JSON.stringify([row.productId, row.uom]);
        open.set(
          key,
          row.quantity === null || open.get(key) === null
            ? null
            : (open.get(key) ?? new Prisma.Decimal(0)).add(row.quantity),
        );
      }
    return stockAnalytics(
      moves,
      asOf,
      dormant,
      window,
      new Map(
        catalog.map((p) => [
          p.id,
          {
            brand: p.brandName,
            category: p.categoryName,
            lead: p.supplierLinks[0]?.leadTimeDays ?? null,
          },
        ]),
      ),
      (m) => {
        const p = prices.get(m.purchaseOrderLineId ?? '');
        if (!p || m.uom !== p.uom) return null;
        const r = rates(
          p.currencyCode,
          m.effectiveAt.toISOString().slice(0, 10),
        );
        return r ? p.unitCost.times(r.rate) : null;
      },
      open,
    );
  }
}
