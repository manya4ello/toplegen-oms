/**
 * ReportsExportService — file-format output (Excel, CSV/QB).
 *
 * SRP: this service knows how to serialise report data into downloadable file
 * formats. It delegates data retrieval to ReportsService and does not own any
 * business-domain state.
 */

import * as ExcelJS from 'exceljs';
import { Injectable } from '@nestjs/common';
import { withScrubbedPricing } from '../auth/sensitive-pricing';
import type { AuthUser } from '../auth/auth.types';
import { IntegrationConfigService } from '../integrations/config/integration-config.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { ReportsService } from './reports.service';
import type { QbExportFilter, ReportFilter, QbExportType } from './reports.types';

@Injectable()
export class ReportsExportService {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly integrationConfigService: IntegrationConfigService,
  ) {}

  async exportExcel(
    reportType: string,
    filter: ReportFilter,
    actor?: AuthUser,
  ): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Toplegen';
    workbook.created = new Date();

    const ws = workbook.addWorksheet('Report');

    switch (reportType) {
      case 'sales': {
        const report = await this.reportsService.getSalesReport(filter);
        ws.columns = [
          { header: 'Order No', key: 'orderNo', width: 16 },
          { header: 'Customer', key: 'customerName', width: 30 },
          { header: 'Manager', key: 'managerName', width: 20 },
          { header: 'Date', key: 'confirmedAt', width: 14 },
          { header: 'Amount', key: 'totalAmount', width: 14 },
          { header: 'Currency', key: 'currencyCode', width: 10 },
          { header: 'Status', key: 'status', width: 18 },
        ];
        ws.addRows(report.lines);
        break;
      }
      case 'ar': {
        const report = await this.reportsService.getArReport(filter);
        ws.columns = [
          { header: 'Company', key: 'companyName', width: 30 },
          { header: 'Total Owed', key: 'totalOwed', width: 14 },
          { header: 'Overdue', key: 'overdueAmount', width: 14 },
          { header: 'Oldest Due Date', key: 'oldestDueDate', width: 16 },
          { header: 'Currency', key: 'currencyCode', width: 10 },
          { header: 'Owner', key: 'followUpOwner', width: 20 },
        ];
        ws.addRows(report.lines);
        break;
      }
      case 'ap': {
        const report = await this.reportsService.getApReport(filter);
        ws.columns = [
          { header: 'Company', key: 'companyName', width: 30 },
          { header: 'Total Owed', key: 'totalOwed', width: 14 },
          { header: 'Overdue', key: 'overdueAmount', width: 14 },
          { header: 'Oldest Due Date', key: 'oldestDueDate', width: 16 },
          { header: 'Currency', key: 'currencyCode', width: 10 },
        ];
        ws.addRows(report.lines);
        break;
      }
      case 'shipment-delays': {
        const report = await this.reportsService.getShipmentDelayReport();
        ws.columns = [
          { header: 'Order No', key: 'orderNo', width: 16 },
          { header: 'Customer', key: 'customerName', width: 30 },
          { header: 'Manager', key: 'managerName', width: 20 },
          { header: 'Promised Date', key: 'promisedDate', width: 16 },
          { header: 'Days Overdue', key: 'daysOverdue', width: 14 },
          { header: 'Status', key: 'shipmentStatus', width: 18 },
        ];
        ws.addRows(report.lines);
        break;
      }
      case 'open-obligations': {
        const report = await this.reportsService.getOpenObligationsReport();
        ws.columns = [
          { header: 'Order No', key: 'orderNo', width: 16 },
          { header: 'Customer', key: 'customerName', width: 30 },
          { header: 'Product', key: 'productName', width: 30 },
          { header: 'Open Qty', key: 'openQty', width: 12 },
          { header: 'UOM', key: 'uom', width: 10 },
          { header: 'Promised Date', key: 'promisedDate', width: 16 },
        ];
        ws.addRows(report.lines as Record<string, unknown>[]);
        break;
      }
      case 'rfq-conversion': {
        const report = await this.reportsService.getRfqConversionReport(filter);
        ws.columns = [
          { header: 'Metric', key: 'metric', width: 24 },
          { header: 'Value', key: 'value', width: 16 },
        ];
        ws.addRows([
          { metric: 'Total RFQs', value: report.total },
          { metric: 'In Progress', value: report.inProgress },
          { metric: 'Won', value: report.won },
          { metric: 'Lost', value: report.lost },
          { metric: 'Conversion Rate', value: report.conversionRate },
          { metric: 'Avg Response Hours', value: report.averageResponseHours },
        ]);
        break;
      }
      case 'margin': {
        const report = withScrubbedPricing(
          await this.reportsService.getMarginReport(filter),
          actor,
        );
        ws.columns = [
          { header: 'Order No', key: 'orderNo', width: 16 },
          { header: 'Customer', key: 'customerName', width: 30 },
          { header: 'Manager', key: 'managerName', width: 20 },
          { header: 'Date', key: 'confirmedAt', width: 14 },
          { header: 'Amount', key: 'totalAmount', width: 14 },
          { header: 'Currency', key: 'currencyCode', width: 10 },
          { header: 'Base currency', key: 'baseCurrencyCode', width: 14 },
          { header: 'Revenue (base)', key: 'revenueAmount', width: 16 },
          { header: 'Planned cost', key: 'plannedCostAmount', width: 16 },
          { header: 'Expected cost', key: 'expectedCostAmount', width: 16 },
          { header: 'Actual cost', key: 'actualCostAmount', width: 16 },
          { header: 'Landed cost', key: 'landedCostAmount', width: 16 },
          { header: 'Currency effect', key: 'currencyEffectAmount', width: 16 },
          { header: 'Return credits', key: 'returnCreditAmount', width: 16 },
          { header: 'Planned %', key: 'plannedMarginPct', width: 12 },
          { header: 'Expected %', key: 'expectedMarginPct', width: 12 },
          { header: 'Actual %', key: 'actualMarginPct', width: 12 },
          { header: 'Deviation pp', key: 'deviation', width: 14 },
          { header: 'Calculation state', key: 'calculationState', width: 18 },
          { header: 'Unavailable reasons', key: 'unavailableReasons', width: 32 },
          { header: 'Calculated at', key: 'calculatedAt', width: 22 },
        ];
        ws.addRows(
          report.lines.map((line) => ({
            ...line,
            unavailableReasons: line.unavailableReasons.join(', '),
          })) as unknown as Record<string, unknown>[],
        );
        break;
      }
      default:
        ws.addRow(['No data for report type: ' + reportType]);
    }

    ws.getRow(1).font = { bold: true };

    return (await workbook.xlsx.writeBuffer()) as unknown as Buffer;
  }

  async getQbExportCsv(filter: QbExportFilter): Promise<string> {
    if (!this.prismaService.connectionEnabled) return '';

    const { dateFrom, dateTo, type } = filter;
    const from = dateFrom ? new Date(dateFrom) : undefined;
    const to = dateTo ? new Date(dateTo + 'T23:59:59Z') : undefined;

    const tenantId = this.tenantContext.getTenantId();
    const qbMapping = await this.integrationConfigService.getQbMapping(tenantId);
    const acct = {
      salesRevenue: qbMapping?.salesRevenue ?? 'SALES_REVENUE',
      accountsReceivable: qbMapping?.accountsReceivable ?? 'AR',
      costOfGoods: qbMapping?.costOfGoods ?? 'COGS',
      freightLandedCost: qbMapping?.freightLandedCost ?? 'FREIGHT',
      accountsPayable: qbMapping?.accountsPayable ?? 'AP',
      customerDeposits: qbMapping?.customerDeposits ?? 'DEPOSITS',
    };

    const rows: string[] = [];

    if (type === 'invoice') {
      const orders = await this.prismaService.salesOrder.findMany({
        where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }],
          tenantId,
          status: { in: ['confirmed', 'partially_sourced', 'fully_sourced', 'partially_fulfilled', 'fulfilled', 'closed'] },
          ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
        },
        orderBy: { createdAt: 'asc' },
      });
      rows.push('Type,DocNo,CustomerName,Date,Amount,Currency,Terms,Memo,RevenueAccount,ARAccount');
      for (const o of orders) {
        rows.push([
          'Invoice',
          o.orderNo,
          this.csvCell(o.customerCompanyName),
          o.createdAt.toISOString().slice(0, 10),
          String(parseFloat(o.totalAmount) || 0),
          o.currencyCode,
          this.csvCell(o.paymentTerms),
          this.csvCell(`OMS Order ${o.orderNo}`),
          acct.salesRevenue,
          acct.accountsReceivable,
        ].join(','));
      }
    }

    if (type === 'bill') {
      const pos = await this.prismaService.procPurchaseOrder.findMany({
        where: {
          tenantId,
          origin: { not: 'external_history' },
          status: { not: 'historical_executed' },
          ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
        },
        orderBy: { createdAt: 'asc' },
      });
      rows.push('Type,DocNo,SupplierName,Date,Amount,Currency,Memo,COGSAccount,APAccount');
      for (const po of pos) {
        const offerJson = po.sourceOfferJson as Record<string, unknown> | null;
        const currency = String(po.currencyCode ?? offerJson?.currencyCode ?? '');
        rows.push([
          'Bill',
          po.poNo,
          this.csvCell(po.supplierCompanyName),
          po.createdAt.toISOString().slice(0, 10),
          String(parseFloat(po.totalAmount) || 0),
          currency,
          this.csvCell(`OMS PO ${po.poNo}`),
          acct.costOfGoods,
          acct.accountsPayable,
        ].join(','));
      }
    }

    if (type === 'payment') {
      const entries = await this.prismaService.finBalanceEntry.findMany({
        where: {
          tenantId,
          status: 'settled',
          ...(from || to ? { updatedAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
        },
        orderBy: { updatedAt: 'asc' },
      });
      rows.push('Type,RefNo,CompanyName,Date,Amount,Currency,Kind,Memo,Account');
      for (const e of entries) {
        rows.push([
          e.kind === 'receivable' ? 'Payment' : 'BillPayment',
          e.referenceNo,
          this.csvCell(e.companyName),
          e.updatedAt.toISOString().slice(0, 10),
          String(parseFloat(e.amount) || 0),
          e.currencyCode,
          e.kind,
          this.csvCell(`${e.referenceType} ${e.referenceNo}`),
          e.kind === 'receivable' ? acct.accountsReceivable : acct.accountsPayable,
        ].join(','));
      }
    }

    return rows.join('\n');
  }

  private csvCell(value: string | null | undefined): string {
    const s = String(value ?? '');
    const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    return '"' + safe.replace(/"/g, '""') + '"';
  }
}
