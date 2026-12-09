import { Prisma } from '@prisma/client';
import { Workbook } from 'exceljs';
import { meetingFactOrder } from './meeting-report-totals';
import type { MeetingReportService } from './meeting-report.service';
import type { MeetingFact, MeetingTotals } from './meeting-report.types';

type Bundle = Awaited<ReturnType<MeetingReportService['bundle']>>;
const coverageColumns = ['Records', 'Rows', 'Known ILS', 'Missing date', 'Missing amount', 'Missing currency', 'Missing rate', 'Review'];
const sections = ['shipments', 'purchases', 'funnel'] as const;
const periods = ['current', 'previous', 'unallocated'] as const;

function number(value: string | null | undefined) {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && new Prisma.Decimal(value).sd() <= 15 ? parsed : value;
}

function totals(row: MeetingTotals) {
  const coverage = row.coverage;
  return [row.documentCount, row.rowCount, number(row.ilsAmount), coverage.missingDate, coverage.missingAmount, coverage.missingCurrency, coverage.missingRate, coverage.review];
}

function internalLink(path: string, origin?: string) {
  if (origin && path.startsWith('/app/')) {
    try {
      const url = new URL(origin);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        return { text: path, hyperlink: new URL(path, url).href };
      }
    } catch { /* Keep the application path when this installation has no valid public origin. */ }
  }
  return path;
}

export async function meetingWorkbook(bundle: Bundle, appUrl?: string): Promise<Buffer> {
  const book = new Workbook();
  const summary = book.addWorksheet('Meeting');
  const summaryCurrency = book.addWorksheet('Original currencies');
  const groups = book.addWorksheet('Groups');
  const evidence = book.addWorksheet('Evidence and gaps');
  const crm = book.addWorksheet('Companies without country');
  summary.addRows([
    ['Period', bundle.report.period], ['Anchor', bundle.report.anchor], ['Calendar time zone', bundle.report.timeZone],
    ['Include UAT', bundle.report.includeUat], ['Current dates', bundle.report.current.from, bundle.report.current.to],
    ['Previous dates', bundle.report.previous.from, bundle.report.previous.to],
    ['Issued invoices', bundle.report.invoices.status], ['Received money', bundle.report.receipts.status],
    ['Legacy Direct Trade shipment sources', bundle.report.coverageSources.legacyDirectTradeShipments],
    ['Unallocated rows lack a date that assigns them to either period'],
    ['Known amounts and ILS totals exclude rows with missing evidence; Review figures remain included when dated and eligible'],
    ['ILS rate uses the latest eligible direct rate on or before the fact date'],
    [], ['Window', 'Section', 'Stage', 'Status', ...coverageColumns],
  ]);
  summaryCurrency.addRow(['Window', 'Section', 'Stage', 'Currency', 'Known original amount']);
  groups.addRow(['Window', 'Section', 'Stage', 'Territory', 'Company', 'Country', ...coverageColumns, 'Known original amounts']);
  for (const comparison of periods) {
    const window = bundle.report[comparison];
    for (const section of sections) {
      const view = window[section];
      if (view.status !== 'available') {
        summary.addRow([comparison, section, null, view.status]);
        continue;
      }
      if ('stages' in view) {
        for (const stage of view.stages) {
          summary.addRow([comparison, section, stage.stage, view.status, ...totals(stage)]);
          for (const native of stage.currencies) summaryCurrency.addRow([comparison, section, stage.stage, native.currency, number(native.amount)]);
          for (const group of stage.groups) groups.addRow([comparison, section, stage.stage, group.territory, null, null, ...totals(group), group.currencies.map(amount => `${amount.currency} ${amount.amount}`).join('; ')]);
        }
        continue;
      }
      summary.addRow([comparison, section, null, view.status, ...totals(view)]);
      for (const native of view.currencies) summaryCurrency.addRow([comparison, section, null, native.currency, number(native.amount)]);
      for (const group of view.groups) groups.addRow([comparison, section, null, group.territory, group.name, group.countryCode, ...totals(group), group.currencies.map(amount => `${amount.currency} ${amount.amount}`).join('; ')]);
    }
  }

  evidence.addRow(['Window', 'Section', 'Stage', 'Number', 'Source', 'Date', 'Date evidence', 'Company', 'Country', 'Territory',
    'Quantity', 'Unit', 'Currency', 'Recorded amount', 'Known ILS', 'Rate', 'Rate date', 'Rate basis', 'Rate source', 'Review', 'UAT', 'Issues', 'Evidence reasons', 'Application link', 'Amount evidence', 'Valuation date', 'Valuation document']);
  for (const comparison of periods) {
    for (const section of sections) {
      const rows: MeetingFact[] | null = bundle.rows[comparison][section];
      for (const row of [...(rows ?? [])].sort(meetingFactOrder)) {
        evidence.addRow([comparison, section, row.stage, row.number, row.source, row.date, row.dateBasis, row.party.name,
          row.party.countryCode, row.party.territory, number(row.quantity), row.uom, row.currency, number(row.amount), number(row.ilsAmount),
          number(row.rate), row.rateDate, row.rateBasis, row.rateSource, row.review, row.uat, row.issues.join(', '), row.reasons.join(', '), internalLink(row.href, appUrl),
          row.amountBasis, row.valuationDate, row.valuationHref ? internalLink(row.valuationHref, appUrl) : null]);
      }
    }
  }
  crm.addRows([['Status', bundle.report.companiesWithoutCountry.status], ['Total', bundle.report.companiesWithoutCountry.total], ['Company', 'Review', 'UAT', 'Application link']]);
  for (const row of bundle.report.companiesWithoutCountry.rows) crm.addRow([row.name, row.review, row.uat, internalLink(row.href, appUrl)]);
  for (const sheet of book.worksheets) {
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    for (const col of sheet.columns) col.width = 20;
    sheet.getRow(1).font = { bold: true };
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
