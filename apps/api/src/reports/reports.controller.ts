import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { withScrubbedPricing } from '../auth/sensitive-pricing';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { ReportsService } from './reports.service';
import { ReportsExportService } from './reports-export.service';
import { ManagementPictureService } from './management-picture.service';
import type {
  ManagementPictureQuery,
  QbExportType,
  ReportFilter,
} from './reports.types';

@Controller('reports')
@UseGuards(AuthGuard, PermissionsGuard)
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly reportsExportService: ReportsExportService,
    private readonly managementPictureService: ManagementPictureService,
  ) {}

  @Get('management-picture')
  @RequirePermissions(
    'dashboard.read',
    'tasks.oversee',
    'sales_order.read',
    'purchase_order.read',
    'shipment.read',
    'inventory.read',
    'balances.read',
    'pricing.margin.read',
    'pricing.cost.read',
  )
  async getManagementPicture(
    @Query() query: Record<string, string>,
    @CurrentUser() actor: AuthUser,
  ) {
    const picture = await this.managementPictureService.getPicture(
      actor,
      buildManagementQuery(query),
    );
    return withScrubbedPricing(picture, actor);
  }

  @Get('workspace')
  @RequirePermissions('dashboard.read')
  getReportsWorkspace() {
    return this.reportsService.getReportsWorkspace();
  }

  @Get('sales')
  @RequirePermissions('dashboard.read')
  getSalesReport(@Query() query: Record<string, string>) {
    return this.reportsService.getSalesReport(buildFilter(query));
  }

  @Get('ar')
  @RequirePermissions('balances.read')
  getArReport(@Query() query: Record<string, string>) {
    return this.reportsService.getArReport(buildFilter(query));
  }

  @Get('ap')
  @RequirePermissions('balances.read')
  getApReport(@Query() query: Record<string, string>) {
    return this.reportsService.getApReport(buildFilter(query));
  }

  @Get('shipment-delays')
  @RequirePermissions('shipment.read')
  getShipmentDelayReport() {
    return this.reportsService.getShipmentDelayReport();
  }

  @Get('open-obligations')
  @RequirePermissions('sales_order.read')
  getOpenObligationsReport() {
    return this.reportsService.getOpenObligationsReport();
  }

  @Get('rfq-conversion')
  @RequirePermissions('rfq.read')
  getRfqConversionReport(@Query() query: Record<string, string>) {
    return this.reportsService.getRfqConversionReport(buildFilter(query));
  }

  @Get('margin')
  @RequirePermissions('dashboard.read', 'pricing.margin.read')
  async getMarginReport(
    @Query() query: Record<string, string>,
    @CurrentUser() actor: AuthUser,
  ) {
    const report = await this.reportsService.getMarginReport(buildFilter(query));
    return withScrubbedPricing(report, actor);
  }

  @Get('margin/export/excel')
  @RequirePermissions('dashboard.read', 'pricing.margin.read')
  async exportMarginExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.sendExcel(res, 'margin', buildFilter(query), actor);
  }

  @Get('dashboard-widgets')
  @RequirePermissions('dashboard.read')
  getDashboardWidgets() {
    return this.reportsService.getDashboardWidgets();
  }

  @Get('sales/export/excel')
  @RequirePermissions('sales_order.read')
  async exportSalesExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.sendExcel(res, 'sales', buildFilter(query));
  }

  @Get('ar/export/excel')
  @RequirePermissions('balances.read')
  async exportArExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.sendExcel(res, 'ar', buildFilter(query));
  }

  @Get('ap/export/excel')
  @RequirePermissions('balances.read')
  async exportApExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.sendExcel(res, 'ap', buildFilter(query));
  }

  @Get('shipment-delays/export/excel')
  @RequirePermissions('shipment.read')
  async exportShipmentDelaysExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.sendExcel(res, 'shipment-delays', buildFilter(query));
  }

  @Get('open-obligations/export/excel')
  @RequirePermissions('sales_order.read')
  async exportOpenObligationsExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.sendExcel(res, 'open-obligations', buildFilter(query));
  }

  @Get('rfq-conversion/export/excel')
  @RequirePermissions('rfq.read')
  async exportRfqConversionExcel(
    @Query() query: Record<string, string>,
    @Res() res: Response,
  ) {
    return this.sendExcel(res, 'rfq-conversion', buildFilter(query));
  }

  @Get('qb-export')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('dashboard.read')
  async qbExport(
    @Query('dateFrom') dateFrom: string,
    @Query('dateTo') dateTo: string,
    @Query('type') type: string,
    @Res() res: Response,
  ) {
    const validTypes = ['invoice', 'bill', 'payment'];
    const exportType = validTypes.includes(type) ? (type as QbExportType) : 'invoice';
    const csv = await this.reportsExportService.getQbExportCsv({ dateFrom, dateTo, type: exportType });
    const filename = `qb-${exportType}-${dateFrom ?? 'all'}-${dateTo ?? 'all'}.csv`;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }

  private async sendExcel(
    res: Response,
    type: string,
    filter: ReportFilter,
    actor?: AuthUser,
  ): Promise<void> {
    const buffer = await this.reportsExportService.exportExcel(type, filter, actor);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=report-${type}.xlsx`,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.send(buffer);
  }
}

function buildFilter(query: Record<string, string>): ReportFilter {
  return {
    dateFrom: query.dateFrom || undefined,
    dateTo: query.dateTo || undefined,
    managerName: query.managerName || undefined,
    companyId: query.companyId || undefined,
    companyName: query.companyName || undefined,
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function optionalBoolean(
  value: string | undefined,
  field: string,
): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequestException(`${field} must be true or false`);
}

function optionalNumber(
  value: string | undefined,
  field: string,
): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new BadRequestException(`${field} must be a finite number`);
  }
  return parsed;
}

function boundedInteger(
  value: string | undefined,
  fallback: number,
  maximum: number,
  field: string,
): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new BadRequestException(`${field} must be a non-negative integer`);
  }
  return Math.min(parsed, maximum);
}

function buildManagementQuery(
  query: Record<string, string>,
): ManagementPictureQuery {
  for (const field of ['dateFrom', 'dateTo', 'dueFrom', 'dueTo'] as const) {
    const value = query[field];
    if (value && !DATE_RE.test(value)) {
      throw new BadRequestException(`${field} must be in YYYY-MM-DD format`);
    }
  }
  const waitingParty = query.waitingParty;
  if (
    waitingParty &&
    !['customer', 'supplier', 'internal', 'system', 'other'].includes(
      waitingParty,
    )
  ) {
    throw new BadRequestException('waitingParty is invalid');
  }
  const minMarginPct = optionalNumber(query.minMarginPct, 'minMarginPct');
  const maxMarginPct = optionalNumber(query.maxMarginPct, 'maxMarginPct');
  if (
    minMarginPct !== undefined &&
    maxMarginPct !== undefined &&
    minMarginPct > maxMarginPct
  ) {
    throw new BadRequestException('minMarginPct cannot exceed maxMarginPct');
  }
  return {
    dateFrom: query.dateFrom || undefined,
    dateTo: query.dateTo || undefined,
    companyId: query.companyId || undefined,
    companyName: query.companyName || undefined,
    processKey: query.process || undefined,
    responsibleRoleCode: query.responsibleRole || undefined,
    responsibleUserId: query.responsibleUser || undefined,
    dueFrom: query.dueFrom || undefined,
    dueTo: query.dueTo || undefined,
    waitingPartyType: waitingParty as ManagementPictureQuery['waitingPartyType'],
    exception: optionalBoolean(query.exception, 'exception'),
    overdue: optionalBoolean(query.overdue, 'overdue'),
    minMarginPct,
    maxMarginPct,
    search: query.search || undefined,
    workLimit: boundedInteger(query.workLimit, 20, 100, 'workLimit'),
    workOffset: boundedInteger(query.workOffset, 0, 100_000, 'workOffset'),
    portfolioLimit: boundedInteger(
      query.portfolioLimit,
      20,
      100,
      'portfolioLimit',
    ),
    portfolioOffset: boundedInteger(
      query.portfolioOffset,
      0,
      100_000,
      'portfolioOffset',
    ),
  };
}
