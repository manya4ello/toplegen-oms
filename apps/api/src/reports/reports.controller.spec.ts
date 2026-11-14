import type { AuthUser } from '../auth/auth.types';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { ReportsController } from './reports.controller';

describe('ReportsController sensitive margin boundary', () => {
  const actor: AuthUser = {
    id: '00000000-0000-4000-8000-000000000001',
    tenantId: 'default',
    login: 'margin-reader@example.test',
    displayName: 'Margin Reader',
    roles: ['sales_manager'],
    permissions: ['dashboard.read', 'pricing.margin.read'],
  };

  it('keeps margin visible but removes cost components from JSON', async () => {
    const reportsService = {
      getMarginReport: jest.fn().mockResolvedValue({
        avgActualMarginPct: 18,
        lines: [
          {
            plannedCostAmount: '100.00',
            actualCostAmount: '120.00',
            actualMarginPct: 18,
          },
        ],
      }),
    };
    const controller = new ReportsController(
      reportsService as never,
      {} as never,
      {} as never,
    );

    const result = await controller.getMarginReport({}, actor);

    expect(result.lines[0]!.plannedCostAmount).toBeNull();
    expect(result.lines[0]!.actualCostAmount).toBeNull();
    expect(result.lines[0]!.actualMarginPct).toBe(18);
  });

  it('passes the authenticated actor into the Excel export boundary', async () => {
    const reportsExportService = {
      exportExcel: jest.fn().mockResolvedValue(Buffer.from('xlsx')),
    };
    const response = {
      setHeader: jest.fn(),
      send: jest.fn(),
    };
    const controller = new ReportsController(
      {} as never,
      reportsExportService as never,
      {} as never,
    );

    await controller.exportMarginExcel({}, response as never, actor);

    expect(reportsExportService.exportExcel).toHaveBeenCalledWith(
      'margin',
      expect.any(Object),
      actor,
    );
  });

  it('passes bounded management filters and the authenticated manager to the read model', async () => {
    const management = { getPicture: jest.fn().mockResolvedValue({}) };
    const controller = new ReportsController(
      {} as never,
      {} as never,
      management as never,
    );

    await controller.getManagementPicture(
      {
        dateFrom: '2026-07-01',
        dateTo: '2026-07-15',
        exception: 'true',
        overdue: 'false',
        waitingParty: 'supplier',
        dueFrom: '2026-07-10',
        workLimit: '500',
      },
      actor,
    );

    expect(management.getPicture).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        dateFrom: '2026-07-01',
        dateTo: '2026-07-15',
        exception: true,
        overdue: false,
        waitingPartyType: 'supplier',
        dueFrom: '2026-07-10',
        workLimit: 100,
        portfolioLimit: 20,
      }),
    );
  });

  it('keeps the sensitive-pricing scrub at the management response boundary', async () => {
    const management = {
      getPicture: jest.fn().mockResolvedValue({
        margin: { avgActualMarginPct: 18 },
        unshippedPortfolio: { items: [{ actualMarginPct: 17 }] },
      }),
    };
    const controller = new ReportsController(
      {} as never,
      {} as never,
      management as never,
    );
    const actorWithoutMargin = {
      ...actor,
      permissions: ['dashboard.read'],
    } as AuthUser;

    const result = await controller.getManagementPicture({}, actorWithoutMargin);

    expect(result).toMatchObject({
      margin: { avgActualMarginPct: null },
      unshippedPortfolio: { items: [{ actualMarginPct: null }] },
    });
  });
});

describe('management report rights', () => {
  const required = (handler: object) =>
    Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler) as string[];

  it('refuses the margin report without the margin permission', () => {
    expect(required(ReportsController.prototype.getMarginReport)).toEqual([
      'dashboard.read',
      'pricing.margin.read',
    ]);
  });

  it('refuses the management picture without oversight, finance, margin and cost access', () => {
    expect(required(ReportsController.prototype.getManagementPicture)).toEqual(
      expect.arrayContaining([
        'dashboard.read',
        'tasks.oversee',
        'balances.read',
        'pricing.margin.read',
        'pricing.cost.read',
      ]),
    );
  });
});
