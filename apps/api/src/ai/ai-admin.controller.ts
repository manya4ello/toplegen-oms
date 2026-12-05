import { Body, Controller, Get, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { AiEmployeeService, type AiAutonomyMode } from './agent/ai-employee.service';
import { AiProviderRegistryService } from './ai-provider-registry.service';
import type {
  AiNetworkPolicy,
  AiProviderKind,
  AiProviderUpsertInput,
  AiTaskClass,
} from './ai-provider.types';

@Controller('ai/admin')
@UseGuards(AuthGuard, PermissionsGuard)
export class AiAdminController {
  constructor(
    private readonly providers: AiProviderRegistryService,
    private readonly employees: AiEmployeeService,
  ) {}

  @Get('providers')
  @RequirePermissions('settings.read')
  async listProviders() {
    return {
      providers: await this.providers.listProviders(),
      routes: await this.providers.listRoutes(),
    };
  }

  @Put('providers')
  @RequirePermissions('settings.manage')
  saveProvider(
    @Body() body: {
      id?: string;
      code: string;
      displayName: string;
      kind: AiProviderKind;
      apiKey?: string;
      baseUrl?: string | null;
      defaultModel: string;
      networkPolicy?: AiNetworkPolicy;
      supportsTools?: boolean;
      inputCostPerMillionUsd?: number | null;
      outputCostPerMillionUsd?: number | null;
      isActive?: boolean;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.providers.saveProvider(body as AiProviderUpsertInput, actor);
  }

  @Get('providers/:id/models')
  @RequirePermissions('settings.read')
  listModels(@Param('id') id: string) {
    return this.providers.listOpenAiModels(id);
  }

  @Post('providers/:id/test')
  @RequirePermissions('settings.manage')
  testProvider(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.providers.testProvider(id, actor);
  }

  @Patch('routes/:taskClass')
  @RequirePermissions('settings.manage')
  setRoute(
    @Param('taskClass') taskClass: AiTaskClass,
    @Body() body: { providerProfileId: string; model: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.providers.setRoute(taskClass, body, actor);
  }

  @Get('templates')
  @RequirePermissions('settings.read')
  listTemplates() {
    return this.employees.listTemplates();
  }

  @Get('employees')
  @RequirePermissions('settings.read')
  listEmployees() {
    return this.employees.listEmployees();
  }

  @Post('employees')
  @RequirePermissions('settings.manage')
  createEmployee(
    @Body() body: {
      templateCode: string;
      displayName?: string;
      instructions?: string;
      allowedActions?: string[];
      channels?: string[];
      autonomyMode?: AiAutonomyMode;
      providerTaskClass?: AiTaskClass;
      requiredEvaluation?: boolean;
      monthlyBudgetUsd?: number | null;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.employees.createEmployee(body, actor);
  }

  @Patch('employees/:id')
  @RequirePermissions('settings.manage')
  updateEmployee(
    @Param('id') id: string,
    @Body() body: {
      displayName?: string;
      instructions?: string;
      allowedActions?: string[];
      channels?: string[];
      autonomyMode?: AiAutonomyMode;
      providerTaskClass?: AiTaskClass;
      requiredEvaluation?: boolean;
      monthlyBudgetUsd?: number | null;
      isActive?: boolean;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.employees.updateEmployee(id, body, actor);
  }

  @Post('employees/:id/evaluations')
  @RequirePermissions('settings.manage')
  startEvaluation(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.employees.startEvaluation(id, actor);
  }

  @Post('evaluations/:id/complete')
  @RequirePermissions('settings.manage')
  completeEvaluation(
    @Param('id') id: string,
    @Body() body: {
      passed: boolean;
      score?: number | null;
      caseResults: Array<{ caseId: string; passed: boolean; note?: string }>;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.employees.completeEvaluation(id, body, actor);
  }

  @Get('metrics')
  @RequirePermissions('settings.read')
  listMetrics(@Query('limit') limit?: string) {
    return this.employees.listMetrics(limit ? Number(limit) : 100);
  }

  @Post('metrics/:id/correction')
  @RequirePermissions('settings.manage')
  recordCorrection(
    @Param('id') id: string,
    @Body() body: { note: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.employees.recordCorrection(id, body.note ?? '', actor);
  }
}
