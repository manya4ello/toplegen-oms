import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { projectICountClientStatement } from '../integrations/icount/icount-client-ledger';
import { cashAnalytics } from './cash-analytics';
@Injectable()
export class CashAnalyticsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ctx: TenantContextService,
    private readonly fx: CurrenciesService,
  ) {}
  async read(actor: AuthUser) {
    const tenantId = this.ctx.getTenantId();
    if (
      actor.tenantId !== tenantId ||
      actor.principalType === 'service' ||
      actor.portalCompanyId ||
      actor.portalRole ||
      !actor.permissions.includes('balances.read')
    )
      throw new ForbiddenException();
    const asOf = new Date().toISOString().slice(0, 10),
      visibility = companyVisibilityWhere(actor);
    const scoped = visibility.managerUserId
      ? await this.db.crmCompany.findMany({
          where: { tenantId, ...visibility },
          select: { id: true },
        })
      : null;
    const entries = await this.db.finBalanceEntry.findMany({
      where: {
        tenantId,
        kind: { in: ['receivable', 'payable'] },
        status: { not: 'cancelled' },
        ...(scoped ? { companyId: { in: scoped.map((c) => c.id) } } : {}),
      },
      select: {
        companyId: true,
        companyName: true,
        kind: true,
        openAmount: true,
        currencyCode: true,
        dueDate: true,
        createdAt: true,
        events: {
          where: { tenantId, eventType: 'settled' },
          select: {
            occurredAt: true,
            signedAmount: true,
            sourceType: true,
            detailJson: true,
          },
        },
      },
    });
    const rates = await this.fx.reportRatesToIls(
      [...new Set(entries.map((r) => r.currencyCode))],
      asOf,
    );
    const statements = await this.db.$transaction(
      async (tx) => {
        const config = await tx.integrationConfig.findFirst({
          where: { tenantId, provider: 'icount', isActive: true },
          select: { id: true },
        });
        if (!config) return null;
        const latest = await tx.externalSyncLog.findFirst({
          where: { tenantId, provider: 'icount', entityType: 'documents' },
          orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
          select: {
            status: true,
            reportJson: true,
            startedAt: true,
            finishedAt: true,
          },
        });
        if (!latest) return [];
        const bindings = await tx.crmCompany.findMany({
          where: {
            tenantId,
            externalSource: 'icount',
            roles: { some: { roleType: 'customer' } },
          },
          select: {
            id: true,
            externalId: true,
            displayName: true,
            managerUserId: true,
          },
        });
        const counts = new Map<string | null, number>();
        for (const c of bindings)
          counts.set(c.externalId, (counts.get(c.externalId) ?? 0) + 1);
        return bindings
          .filter(
            (c) =>
              c.externalId &&
              /^[1-9]\d{0,18}$/.test(c.externalId) &&
              counts.get(c.externalId) === 1 &&
              (!visibility.managerUserId ||
                visibility.managerUserId === c.managerUserId),
          )
          .map((c) => {
            const projection = projectICountClientStatement(
              latest.reportJson,
              c.id,
              c.externalId!,
              {
                status:
                  latest.status === 'done' ||
                  latest.status === 'failed' ||
                  latest.status === 'running'
                    ? latest.status
                    : 'unknown',
                startedAt: latest.startedAt,
                finishedAt: latest.finishedAt,
              },
            );
            return {
              name: c.displayName,
              outcome: projection.outcome,
              closing: projection.source?.closing ?? null,
              through: projection.retrievedThrough,
            };
          });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { ...cashAnalytics(entries, asOf, rates), statements };
  }
}
