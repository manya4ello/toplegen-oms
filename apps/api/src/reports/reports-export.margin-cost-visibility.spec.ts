import * as ExcelJS from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { ReportsController } from './reports.controller';
import { ReportsExportService } from './reports-export.service';

// Risk P-1: cost is empty in the real Excel bytes for actors without pricing.cost.read.
const COST_HEADERS = ['Planned cost', 'Expected cost', 'Actual cost', 'Landed cost', 'Currency effect'];
const MARGIN_HEADERS = ['Planned %', 'Expected %', 'Actual %', 'Deviation pp'];

function actor(permissions: AuthUser['permissions']): AuthUser {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    tenantId: 'default',
    login: 'u@example.test',
    displayName: 'U',
    roles: ['sales_manager'],
    permissions,
  };
}

const marginReport = {
  filter: {},
  avgPlannedMarginPct: 20,
  avgExpectedMarginPct: 19,
  avgActualMarginPct: 18,
  partialCount: 0,
  unavailableCount: 0,
  generatedAt: '2026-12-01T00:00:00.000Z',
  lines: [
    {
      orderNo: 'SO-1',
      customerName: 'Acme',
      managerName: 'Mgr',
      confirmedAt: '2026-11-01',
      totalAmount: '1000.00',
      currencyCode: 'USD',
      baseCurrencyCode: 'USD',
      revenueAmount: '1000.00',
      plannedCostAmount: '777.11',
      expectedCostAmount: '788.22',
      actualCostAmount: '799.33',
      landedCostAmount: '811.44',
      currencyEffectAmount: '5.55',
      returnCreditAmount: '0.00',
      plannedMarginPct: 22.5,
      expectedMarginPct: 21.5,
      actualMarginPct: 20.5,
      deviation: -2,
      calculationState: 'complete',
      unavailableReasons: [] as string[],
      calculatedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
};

async function downloadMarginXlsx(user: AuthUser): Promise<ExcelJS.Worksheet> {
  const reportsService = { getMarginReport: jest.fn().mockResolvedValue(marginReport) };
  const exportService = new ReportsExportService(
    reportsService as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const controller = new ReportsController(reportsService as never, exportService, {} as never);
  let body: Buffer | undefined;
  const res = {
    setHeader: jest.fn(),
    send: jest.fn((b: Buffer) => {
      body = b;
    }),
  };

  await controller.exportMarginExcel({}, res as never, user);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(body as never);
  return wb.getWorksheet('Report')!;
}

function cellsByHeader(ws: ExcelJS.Worksheet): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  ws.getRow(1).eachCell((cell, col) => {
    out[String(cell.value)] = ws.getRow(2).getCell(col).value;
  });
  return out;
}

describe('margin Excel export hides sensitive pricing through the real path', () => {
  it('leaves cost cells empty without pricing.cost.read but keeps margin', async () => {
    const cells = cellsByHeader(
      await downloadMarginXlsx(actor(['dashboard.read', 'pricing.margin.read'])),
    );

    for (const h of COST_HEADERS) expect(cells[h] ?? null).toBeNull();
    expect(cells['Actual %']).toBe(20.5);
    expect(cells['Order No']).toBe('SO-1');
  });

  it('leaves margin cells empty without pricing.margin.read', async () => {
    const cells = cellsByHeader(
      await downloadMarginXlsx(actor(['dashboard.read', 'pricing.margin.read'])),
    );
    // Sanity: margin reader sees margin; cost-only reader below must not.
    expect(cells['Planned %']).toBe(22.5);

    const costOnly = cellsByHeader(
      await downloadMarginXlsx(actor(['dashboard.read', 'pricing.cost.read'])),
    );
    for (const h of MARGIN_HEADERS) expect(costOnly[h] ?? null).toBeNull();
    expect(costOnly['Actual cost']).toBe('799.33');
  });

  it('keeps cost cells for an actor with pricing.cost.read', async () => {
    const cells = cellsByHeader(
      await downloadMarginXlsx(
        actor(['dashboard.read', 'pricing.margin.read', 'pricing.cost.read']),
      ),
    );

    expect(cells['Planned cost']).toBe('777.11');
    expect(cells['Actual cost']).toBe('799.33');
    expect(cells['Landed cost']).toBe('811.44');
    expect(cells['Actual %']).toBe(20.5);
  });

  it('exposes no cost value anywhere in the sheet without the permission', async () => {
    const ws = await downloadMarginXlsx(actor(['dashboard.read', 'pricing.margin.read']));
    const all: string[] = [];
    ws.eachRow((row) => row.eachCell((c) => all.push(String(c.value))));
    for (const secret of ['777.11', '788.22', '799.33', '811.44', '5.55']) {
      expect(all).not.toContain(secret);
    }
  });
});
