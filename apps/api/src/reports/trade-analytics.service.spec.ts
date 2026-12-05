import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import {
  requireTradeRead,
  TradeAnalyticsService,
} from './trade-analytics.service';

const manager = {
  id: 'operator',
  tenantId: 't1',
  roles: ['sales_manager'],
  permissions: ['sales_order.read'],
  displayName: 'Example manager',
} as AuthUser;

describe('trade analytics isolation and coverage', () => {
  it('denies cross-tenant, portal, service buying and cost-blind access before document reads', async () => {
    const db = { connectionEnabled: true };
    const reports = new TradeAnalyticsService(
      db as never,
      { getTenantId: () => 'another' } as never,
      {} as never,
    );
    await expect(reports.facts(manager, 'sales', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(() =>
      requireTradeRead({ ...manager, portalCompanyId: 'customer' }, 'sales'),
    ).toThrow(ForbiddenException);
    expect(() =>
      requireTradeRead(
        { ...manager, permissions: ['purchase_order.read'] },
        'purchases',
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      requireTradeRead(
        {
          ...manager,
          principalType: 'service',
          permissions: ['purchase_order.read', 'pricing.cost.read'],
        },
        'purchases',
      ),
    ).toThrow(ForbiddenException);
  });
  it('requires a human identity for purchasing costs', () => {
    expect(() =>
      requireTradeRead(
        {
          ...manager,
          principalType: 'ai',
          permissions: ['purchase_order.read', 'pricing.cost.read'],
        },
        'purchases',
      ),
    ).toThrow(ForbiddenException);
  });
  it('scopes each source to the manager, keeps missing FX visible and uses the confirmation date', async () => {
    const db = {
      connectionEnabled: true,
      integrationConfig: { findFirst: jest.fn().mockResolvedValue(null) },
      procDirectTradeRecord: { findMany: jest.fn().mockResolvedValue([]) },
      salesOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'a',
            orderNo: 'SO-1',
            origin: 'native',
            confirmedAt: new Date('2026-01-15'),
            companyId: null,
            customerCompanyName: 'Example',
            currencyCode: 'USD',
            totalAmount: '40',
            linesJson: [],
          },
          {
            id: 'b',
            orderNo: 'SO-2',
            origin: 'external_history',
            sourceIssuedAt: new Date('2025-01-15'),
            currencyCode: 'ILS',
            totalAmount: '10',
            linesJson: [],
          },
        ]),
      },
      catalogProduct: { findMany: jest.fn().mockResolvedValue([]) },
      crmCompany: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const reports = new TradeAnalyticsService(
      db as never,
      { getTenantId: () => 't1' } as never,
      { reportRatesToIls: async () => () => null } as never,
    );
    const report = await reports.facts(manager, 'sales', {
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(db.salesOrder.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId: 't1',
      responsibleUserId: 'operator',
    });
    expect(
      db.procDirectTradeRecord.findMany.mock.calls[0][0].where,
    ).toMatchObject({ tenantId: 't1', createdByUserId: 'operator' });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      date: '2026-01-15',
      amount: '40',
      baseAmount: null,
    });
    expect(report.missingRateLines).toBe(1);
  });
});
