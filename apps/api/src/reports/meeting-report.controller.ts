import { Controller, Get, Header, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { meetingWorkbook } from './meeting-report-excel';
import { MeetingReportService } from './meeting-report.service';
import type { AnalyticsQuery } from './trade-analytics.service';

@Controller(['reports/meeting', 'api/v1/analytics/meeting'])
@UseGuards(AuthGuard, PermissionsGuard)
@RequirePermissions('dashboard.read')
export class MeetingReportController {
  constructor(private readonly reports: MeetingReportService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  read(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.reports.read(actor, query);
  }

  @Get('rows')
  @Header('Cache-Control', 'private, no-store')
  rows(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.reports.readRows(actor, query);
  }

  @Get('excel')
  @Header('Cache-Control', 'private, no-store')
  async excel(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser, @Res() response: Response) {
    const bundle = await this.reports.bundle(actor, query);
    const bytes = await meetingWorkbook(bundle, process.env.APP_URL);
    response.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.attachment(`meeting-${bundle.report.period}-${bundle.report.anchor}.xlsx`);
    response.send(bytes);
  }
}
