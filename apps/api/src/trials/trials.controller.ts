import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { TrialsService } from './trials.service';
import { parsePaginationParams } from '../common/pagination';
import { applySort } from '../common/sort';
import type {
  CreateTrialCaseRequest,
  ResolveTrialOutcomeRequest,
  SubmitTrialReportRequest,
} from './trials.types';

const TRIAL_SORT_FIELDS = {
  caseNo: (c: { caseNo: string }) => c.caseNo,
  status: (c: { status: string }) => c.status,
  company: (c: { clientCompanyName: string }) => c.clientCompanyName,
  clientCompanyName: (c: { clientCompanyName: string }) => c.clientCompanyName,
  items: (c: { itemsCount: number }) => c.itemsCount,
  itemsCount: (c: { itemsCount: number }) => c.itemsCount,
  issued: (c: { issuedAt: string }) => c.issuedAt,
  issuedAt: (c: { issuedAt: string }) => c.issuedAt,
  due: (c: { dueAt: string | null }) => c.dueAt,
  dueAt: (c: { dueAt: string | null }) => c.dueAt,
  owner: (c: { responsibleUser: string }) => c.responsibleUser,
  responsibleUser: (c: { responsibleUser: string }) => c.responsibleUser,
};

@Controller('trials')
@UseGuards(AuthGuard, PermissionsGuard)
export class TrialsController {
  constructor(private readonly trialsService: TrialsService) {}

  @Get()
  @RequirePermissions('trial.read')
  async getTrialCasesWorkspace(
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const workspace = await this.trialsService.getTrialCasesWorkspace(q);
    const sorted = applySort(workspace.items, sort, TRIAL_SORT_FIELDS);
    return {
      ...workspace,
      items: sorted.slice(offset, offset + limit),
      total: sorted.length,
      limit,
      offset,
    };
  }

  @Get(':id/workspace')
  @RequirePermissions('trial.read')
  getTrialCaseWorkspace(@Param('id') id: string) {
    return this.trialsService.getTrialCaseWorkspace(id);
  }

  @Post()
  @RequirePermissions('trial.write')
  createTrialCase(
    @Body() body: CreateTrialCaseRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.trialsService.createTrialCase(body, actor);
  }

  @Post(':id/submit-report')
  @RequirePermissions('trial.write')
  submitReport(
    @Param('id') id: string,
    @Body() body: SubmitTrialReportRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.trialsService.submitReport(id, body, actor);
  }

  @Post(':id/resolve-outcome')
  @RequirePermissions('trial.write')
  resolveOutcome(
    @Param('id') id: string,
    @Body() body: ResolveTrialOutcomeRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.trialsService.resolveOutcome(id, body, actor);
  }

  @Post(':id/convert-to-sale')
  @RequirePermissions('trial.write')
  convertToSale(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.trialsService.convertToSale(id, actor);
  }

  @Post(':id/return-from-trial')
  @RequirePermissions('trial.write')
  returnFromTrial(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.trialsService.returnFromTrial(id, actor);
  }
}
