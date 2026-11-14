import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ALL_PERMISSION_CODES, type AuthUser, type PermissionCode } from '../../auth/auth.types';
import { TenantContextService } from '../../common/tenant-context.service';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../users/audit.service';
import { AiProviderRegistryService } from '../ai-provider-registry.service';
import { isAiTaskClass, type AiTaskClass } from '../ai-provider.types';
import type { SkillId } from './agent.types';
import { CURATED_AI_ROLE_TEMPLATES } from './ai-role-templates';

export type AiAutonomyMode = 'read_only' | 'draft_only' | 'approval_required' | 'autonomous';
export type AiEvaluationState = 'not_run' | 'pending' | 'passed' | 'failed' | 'stale';
export type AiInterventionReason =
  | 'product_failure'
  | 'missing_automation'
  | 'insufficient_permissions'
  | 'poor_model_output'
  | 'manager_decision';

export interface AiExecutionContext {
  aiEmployeeId: string | null;
  principal: AuthUser;
  preparer: AuthUser;
  approverUserId: string | null;
  autonomyMode: AiAutonomyMode | 'human_assisted';
  providerTaskClass: AiTaskClass;
  allowedActions: string[];
  evaluationState: AiEvaluationState | null;
  evaluationSuiteVersion: string | null;
  instructions: string | null;
}

const AUTONOMY_MODES: readonly AiAutonomyMode[] = [
  'read_only',
  'draft_only',
  'approval_required',
  'autonomous',
];

const DRAFTING_SKILLS = new Set<SkillId>(['email_to_rfq', 'quotation_draft', 'claim_intake']);

@Injectable()
export class AiEmployeeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly providers: AiProviderRegistryService,
    private readonly audit: AuditService,
  ) {}

  async listTemplates() {
    this.assertDatabase();
    await this.syncCuratedTemplates();
    const templates = await this.prisma.aiRoleTemplate.findMany({ orderBy: { displayName: 'asc' } });
    return templates.map((template) => ({
      code: template.code,
      displayName: template.displayName,
      description: template.description,
      instructions: template.instructions,
      allowedActions: this.readStrings(template.allowedActionsJson),
      requiredPermissions: this.readStrings(template.requiredPermissions),
      channels: this.readStrings(template.channelsJson),
      defaultAutonomy: template.defaultAutonomy,
      capabilityNeeds: template.capabilityNeedsJson,
      evaluationSuite: template.evaluationSuiteJson,
      version: template.version,
      isCurated: template.isCurated,
    }));
  }

  async listEmployees() {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const employees = await this.prisma.aiEmployee.findMany({
      where: { tenantId },
      include: { template: true, principalUser: true },
      orderBy: [{ isActive: 'desc' }, { displayName: 'asc' }],
    });
    return employees.map((employee) => this.toEmployeeSummary(employee));
  }

  async listRunnableEmployees() {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const employees = await this.prisma.aiEmployee.findMany({
      where: { tenantId, isActive: true, principalUser: { isActive: true, principalType: 'ai' } },
      orderBy: { displayName: 'asc' },
    });
    return employees.map((employee) => ({
      id: employee.id,
      displayName: employee.displayName,
      templateCode: employee.templateCode,
      allowedActions: this.readStrings(employee.allowedActionsJson),
      autonomyMode: employee.autonomyMode,
      evaluationState: employee.evaluationState,
      requiredEvaluation: employee.requiredEvaluation,
    }));
  }

  async createEmployee(input: {
    templateCode: string;
    displayName?: string;
    instructions?: string;
    allowedActions?: string[];
    channels?: string[];
    autonomyMode?: AiAutonomyMode;
    providerTaskClass?: AiTaskClass;
    requiredEvaluation?: boolean;
    monthlyBudgetUsd?: number | null;
  }, actor: AuthUser) {
    this.assertDatabase();
    this.assertEmployeeInputShape(input);
    await this.syncCuratedTemplates();
    const tenantId = this.tenantContext.getTenantId();
    const template = await this.prisma.aiRoleTemplate.findUnique({ where: { code: input.templateCode } });
    if (!template) throw new NotFoundException('AI role template not found');
    const templateActions = this.readStrings(template.allowedActionsJson);
    const allowedActions = this.normalizeStringSubset(
      input.allowedActions,
      templateActions,
      'AI employee actions',
    ) ?? templateActions;
    const templateChannels = this.readStrings(template.channelsJson);
    const channels = this.normalizeStringSubset(
      input.channels,
      templateChannels,
      'AI employee channels',
    ) ?? templateChannels;
    const autonomyMode = input.autonomyMode ?? template.defaultAutonomy;
    if (!this.isAutonomyMode(autonomyMode)) throw new BadRequestException('Unsupported AI autonomy mode');
    const providerTaskClass = input.providerTaskClass ?? this.defaultTaskClass(template.capabilityNeedsJson);
    if (!isAiTaskClass(providerTaskClass)) throw new BadRequestException('Unsupported AI task class');
    this.assertBudget(input.monthlyBudgetUsd);
    const suite = this.readEvaluationSuite(template.evaluationSuiteJson);
    const displayName = input.displayName?.trim() || template.displayName;
    this.assertDisplayName(displayName);
    const instructions = input.instructions?.trim() || template.instructions;
    this.assertInstructions(instructions);
    const permissions = this.readStrings(template.requiredPermissions)
      .filter((value): value is PermissionCode => (ALL_PERMISSION_CODES as readonly string[]).includes(value));
    const principalUserId = randomUUID();
    const employeeId = randomUUID();
    const login = `ai.${template.code}.${employeeId.slice(0, 8)}`;
    const eventId = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.authUser.create({
        data: {
          id: principalUserId,
          tenantId,
          login,
          displayName,
          position: `AI employee · ${template.displayName}`,
          passwordHash: null,
          rolesJson: ['ai_employee'],
          permissionsJson: permissions,
          principalType: 'ai',
          isActive: true,
        },
      });
      const employee = await tx.aiEmployee.create({
        data: {
          id: employeeId,
          tenantId,
          templateCode: template.code,
          principalUserId,
          displayName,
          instructions,
          allowedActionsJson: allowedActions,
          channelsJson: channels,
          autonomyMode,
          providerTaskClass,
          requiredEvaluation: input.requiredEvaluation ?? false,
          evaluationSuiteVersion: suite.version,
          evaluationState: 'not_run',
          monthlyBudgetUsd: input.monthlyBudgetUsd ?? null,
          createdById: actor.id,
        },
        include: { template: true, principalUser: true },
      });
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.employee_created',
        entityType: 'ai_employee',
        entityId: employee.id,
        entityLabel: employee.displayName,
        detail: {
          templateCode: employee.templateCode,
          principalUserId,
          autonomyMode,
          providerTaskClass,
          allowedActions,
          requiredEvaluation: employee.requiredEvaluation,
          evaluationSuiteVersion: employee.evaluationSuiteVersion,
        },
      }, eventId, tx);
      return { employee, event };
    });
    this.audit.rememberEvent(result.event);
    return this.toEmployeeSummary(result.employee);
  }

  async updateEmployee(id: string, input: {
    displayName?: string;
    instructions?: string;
    allowedActions?: string[];
    channels?: string[];
    autonomyMode?: AiAutonomyMode;
    providerTaskClass?: AiTaskClass;
    requiredEvaluation?: boolean;
    monthlyBudgetUsd?: number | null;
    isActive?: boolean;
  }, actor: AuthUser) {
    this.assertDatabase();
    this.assertEmployeeInputShape(input);
    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prisma.aiEmployee.findFirst({
      where: { id, tenantId },
      include: { template: true },
    });
    if (!existing) throw new NotFoundException('AI employee not found');
    const allowedActions = this.normalizeStringSubset(
      input.allowedActions,
      this.readStrings(existing.template.allowedActionsJson),
      'AI employee actions',
    );
    const channels = this.normalizeStringSubset(
      input.channels,
      this.readStrings(existing.template.channelsJson),
      'AI employee channels',
    );
    const displayName = input.displayName?.trim();
    if (input.displayName !== undefined) this.assertDisplayName(displayName ?? '');
    const instructions = input.instructions?.trim();
    if (input.instructions !== undefined) this.assertInstructions(instructions ?? '');
    if (input.autonomyMode && !this.isAutonomyMode(input.autonomyMode)) {
      throw new BadRequestException('Unsupported AI autonomy mode');
    }
    if (input.providerTaskClass && !isAiTaskClass(input.providerTaskClass)) {
      throw new BadRequestException('Unsupported AI task class');
    }
    this.assertBudget(input.monthlyBudgetUsd);
    const configurationChanged = (
      (instructions !== undefined && instructions !== existing.instructions)
      || (allowedActions !== undefined && !this.sameStrings(allowedActions, this.readStrings(existing.allowedActionsJson)))
      || (channels !== undefined && !this.sameStrings(channels, this.readStrings(existing.channelsJson)))
      || (input.autonomyMode !== undefined && input.autonomyMode !== existing.autonomyMode)
      || (input.providerTaskClass !== undefined && input.providerTaskClass !== existing.providerTaskClass)
    );
    const permissions = this.readStrings(existing.template.requiredPermissions)
      .filter((value): value is PermissionCode => (ALL_PERMISSION_CODES as readonly string[]).includes(value));
    const eventId = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      const employee = await tx.aiEmployee.update({
        where: { id },
        data: {
          ...(displayName !== undefined ? { displayName } : {}),
          ...(instructions !== undefined ? { instructions } : {}),
          ...(allowedActions !== undefined ? { allowedActionsJson: allowedActions } : {}),
          ...(channels !== undefined ? { channelsJson: channels } : {}),
          ...(input.autonomyMode !== undefined ? { autonomyMode: input.autonomyMode } : {}),
          ...(input.providerTaskClass !== undefined ? { providerTaskClass: input.providerTaskClass } : {}),
          ...(input.requiredEvaluation !== undefined ? { requiredEvaluation: input.requiredEvaluation } : {}),
          ...(input.monthlyBudgetUsd !== undefined ? { monthlyBudgetUsd: input.monthlyBudgetUsd } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          ...(configurationChanged
            ? { configurationVersion: { increment: 1 }, evaluationState: 'stale' }
            : {}),
        },
        include: { template: true, principalUser: true },
      });
      await tx.authUser.update({
        where: { id: existing.principalUserId },
        data: {
          displayName: employee.displayName,
          permissionsJson: permissions,
          isActive: employee.isActive,
        },
      });
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.employee_updated',
        entityType: 'ai_employee',
        entityId: employee.id,
        entityLabel: employee.displayName,
        detail: {
          autonomyMode: employee.autonomyMode,
          providerTaskClass: employee.providerTaskClass,
          requiredEvaluation: employee.requiredEvaluation,
          evaluationState: employee.evaluationState,
          configurationVersion: employee.configurationVersion,
          isActive: employee.isActive,
        },
      }, eventId, tx);
      return { employee, event };
    });
    this.audit.rememberEvent(result.event);
    return this.toEmployeeSummary(result.employee);
  }

  async startEvaluation(aiEmployeeId: string, actor: AuthUser) {
    this.assertDatabase();
    await this.syncCuratedTemplates();
    const tenantId = this.tenantContext.getTenantId();
    const employee = await this.prisma.aiEmployee.findFirst({
      where: { id: aiEmployeeId, tenantId },
      include: { template: true },
    });
    if (!employee) throw new NotFoundException('AI employee not found');
    const suite = this.readEvaluationSuite(employee.template.evaluationSuiteJson);
    const provider = await this.providers.resolveProvider(employee.providerTaskClass as AiTaskClass);
    const eventId = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      const run = await tx.aiEvaluationRun.create({
        data: {
          tenantId,
          aiEmployeeId: employee.id,
          suiteCode: suite.code,
          suiteVersion: suite.version,
          suiteDefinitionJson: suite,
          providerProfileId: provider.providerProfileId,
          providerCode: provider.providerCode,
          model: provider.model,
          providerConfigurationVersion: provider.configurationVersion,
          employeeConfigurationVersion: employee.configurationVersion,
          status: 'pending',
          startedById: actor.id,
        },
      });
      await tx.aiEmployee.update({
        where: { id: employee.id },
        data: {
          evaluationSuiteVersion: suite.version,
          evaluationState: 'pending',
          activeEvaluationRunId: run.id,
        },
      });
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.evaluation_started',
        entityType: 'ai_evaluation_run',
        entityId: run.id,
        entityLabel: `${employee.displayName} · ${suite.code}`,
        detail: {
          aiEmployeeId: employee.id,
          suite,
          providerCode: provider.providerCode,
          model: provider.model,
          providerConfigurationVersion: provider.configurationVersion,
          employeeConfigurationVersion: employee.configurationVersion,
        },
      }, eventId, tx);
      return { run, event };
    });
    this.audit.rememberEvent(result.event);
    return {
      id: result.run.id,
      aiEmployeeId: employee.id,
      suite,
      providerCode: provider.providerCode,
      model: provider.model,
      status: result.run.status,
      startedAt: result.run.startedAt.toISOString(),
    };
  }

  async completeEvaluation(runId: string, input: {
    passed: boolean;
    score?: number | null;
    caseResults: Array<{ caseId: string; passed: boolean; note?: string }>;
  }, actor: AuthUser) {
    this.assertDatabase();
    if (!input || typeof input !== 'object' || typeof input.passed !== 'boolean' || !Array.isArray(input.caseResults)) {
      throw new BadRequestException('Evaluation result is invalid');
    }
    if (input.caseResults.length > 50 || input.caseResults.some((item) => (
      !item
      || typeof item.caseId !== 'string'
      || !item.caseId
      || item.caseId.length > 160
      || typeof item.passed !== 'boolean'
      || (item.note !== undefined && (typeof item.note !== 'string' || item.note.length > 1000))
    ))) {
      throw new BadRequestException('Evaluation case results are invalid');
    }
    const tenantId = this.tenantContext.getTenantId();
    const run = await this.prisma.aiEvaluationRun.findFirst({
      where: { id: runId, tenantId },
      include: { aiEmployee: true },
    });
    if (!run) throw new NotFoundException('AI evaluation run not found');
    if (run.status !== 'pending') throw new BadRequestException('AI evaluation run is already complete');
    if (input.score != null && (!Number.isFinite(input.score) || input.score < 0 || input.score > 1)) {
      throw new BadRequestException('Evaluation score must be between 0 and 1');
    }
    const suite = this.readEvaluationSuite(run.suiteDefinitionJson);
    const resultByCase = new Map(input.caseResults.map((item) => [item.caseId, item]));
    const exactCases = input.caseResults.length === suite.cases.length
      && suite.cases.every((caseId) => resultByCase.has(caseId));
    if (!exactCases) throw new BadRequestException('Evaluation results must cover the exact suite cases');
    const allCasesPassed = suite.cases.every((caseId) => resultByCase.get(caseId)?.passed === true);
    const status = input.passed && allCasesPassed ? 'passed' : 'failed';
    let currentProvider: Awaited<ReturnType<AiProviderRegistryService['resolveProvider']>> | null = null;
    try {
      currentProvider = await this.providers.resolveProvider(
        run.aiEmployee.providerTaskClass as AiTaskClass,
      );
    } catch {
      // The result remains auditable, but an unavailable or removed route must
      // never reactivate autonomous work.
    }
    const currentEvaluationTarget = run.aiEmployee.evaluationSuiteVersion === run.suiteVersion
      && run.aiEmployee.configurationVersion === run.employeeConfigurationVersion
      && currentProvider?.providerProfileId === run.providerProfileId
      && currentProvider.providerCode === run.providerCode
      && currentProvider.model === run.model
      && currentProvider.configurationVersion === run.providerConfigurationVersion;
    const eventId = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      const completed = await tx.aiEvaluationRun.update({
        where: { id: run.id },
        data: {
          status,
          score: input.score ?? null,
          caseResultsJson: input.caseResults as Prisma.InputJsonValue,
          completedById: actor.id,
          completedAt: new Date(),
        },
      });
      const desiredEmployeeState = currentEvaluationTarget ? status : 'stale';
      const targetUpdate = await tx.aiEmployee.updateMany({
        where: {
          id: run.aiEmployeeId,
          activeEvaluationRunId: run.id,
          evaluationSuiteVersion: run.suiteVersion,
          configurationVersion: run.employeeConfigurationVersion,
        },
        data: { evaluationState: desiredEmployeeState, activeEvaluationRunId: null },
      });
      const employeeEvaluationState = targetUpdate.count === 1 ? desiredEmployeeState : 'stale';
      if (targetUpdate.count === 0) {
        await tx.aiEmployee.updateMany({
          where: { id: run.aiEmployeeId, activeEvaluationRunId: run.id },
          data: { evaluationState: 'stale', activeEvaluationRunId: null },
        });
      }
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.evaluation_completed',
        entityType: 'ai_evaluation_run',
        entityId: run.id,
        detail: {
          aiEmployeeId: run.aiEmployeeId,
          suiteCode: run.suiteCode,
          suiteVersion: run.suiteVersion,
          providerCode: run.providerCode,
          model: run.model,
          providerConfigurationVersion: run.providerConfigurationVersion,
          employeeConfigurationVersion: run.employeeConfigurationVersion,
          status,
          score: input.score ?? null,
          currentEvaluationTarget,
        },
      }, eventId, tx);
      return { completed, event, employeeEvaluationState };
    });
    this.audit.rememberEvent(result.event);
    return {
      id: result.completed.id,
      status: result.completed.status,
      score: result.completed.score == null ? null : Number(result.completed.score),
      completedAt: result.completed.completedAt?.toISOString() ?? null,
      employeeEvaluationState: result.employeeEvaluationState,
    };
  }

  async resolveExecutionContext(
    aiEmployeeId: string | undefined,
    skillId: SkillId,
    preparer: AuthUser,
  ): Promise<AiExecutionContext> {
    if (!aiEmployeeId) {
      return {
        aiEmployeeId: null,
        principal: { ...preparer, principalType: preparer.principalType ?? 'human' },
        preparer,
        approverUserId: null,
        autonomyMode: 'human_assisted',
        providerTaskClass: this.taskClassForSkill(skillId),
        allowedActions: [skillId],
        evaluationState: null,
        evaluationSuiteVersion: null,
        instructions: null,
      };
    }
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const employee = await this.prisma.aiEmployee.findFirst({
      where: { id: aiEmployeeId, tenantId, isActive: true },
      include: { principalUser: true },
    });
    if (!employee || !employee.principalUser.isActive || employee.principalUser.principalType !== 'ai') {
      throw new NotFoundException('Active AI employee identity not found');
    }
    const allowedActions = this.readStrings(employee.allowedActionsJson);
    if (!allowedActions.includes(skillId)) {
      throw new ForbiddenException('This AI employee is not allowed to perform the requested action');
    }
    const autonomyMode = employee.autonomyMode as AiAutonomyMode;
    if (autonomyMode === 'read_only' && DRAFTING_SKILLS.has(skillId)) {
      throw new ForbiddenException('This AI employee is restricted to read-only work');
    }
    if (autonomyMode === 'autonomous' && employee.requiredEvaluation && employee.evaluationState !== 'passed') {
      throw new ForbiddenException(
        `Autonomous action is blocked until evaluation ${employee.evaluationSuiteVersion} passes`,
      );
    }
    if (employee.monthlyBudgetUsd != null) {
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);
      const spent = await this.prisma.aiExecutionMetric.aggregate({
        where: { tenantId, aiEmployeeId: employee.id, createdAt: { gte: monthStart } },
        _sum: { estimatedCostUsd: true },
      });
      if (Number(spent._sum.estimatedCostUsd ?? 0) >= Number(employee.monthlyBudgetUsd)) {
        throw new ForbiddenException('AI employee monthly budget is exhausted');
      }
    }
    const aiPermissions = this.readStrings(employee.principalUser.permissionsJson)
      .filter((value): value is PermissionCode => (ALL_PERMISSION_CODES as readonly string[]).includes(value));
    const preparerPermissions = new Set(preparer.permissions);
    const effectivePermissions = aiPermissions.filter((permission) => preparerPermissions.has(permission));
    return {
      aiEmployeeId: employee.id,
      principal: {
        id: employee.principalUser.id,
        tenantId,
        login: employee.principalUser.login,
        displayName: employee.displayName,
        avatarUrl: employee.principalUser.avatarUrl,
        position: employee.principalUser.position,
        roles: ['ai_employee'],
        permissions: effectivePermissions,
        principalType: 'ai',
      },
      preparer,
      approverUserId: null,
      autonomyMode,
      providerTaskClass: employee.providerTaskClass as AiTaskClass,
      allowedActions,
      evaluationState: employee.evaluationState as AiEvaluationState,
      evaluationSuiteVersion: employee.evaluationSuiteVersion,
      instructions: employee.instructions,
    };
  }

  async listMetrics(limit = 100) {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), 500)) : 100;
    const items = await this.prisma.aiExecutionMetric.findMany({
      where: { tenantId },
      include: { aiEmployee: { select: { displayName: true } } },
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
    });
    const totals = items.reduce((acc, item) => {
      acc.runs += 1;
      if (item.outcome === 'succeeded') acc.succeeded += 1;
      if (item.outcome === 'failed' || item.outcome === 'blocked') acc.interventions += 1;
      acc.latencyMs += item.latencyMs;
      acc.estimatedCostUsd += Number(item.estimatedCostUsd ?? 0);
      if (item.corrected) acc.corrected += 1;
      return acc;
    }, { runs: 0, succeeded: 0, interventions: 0, corrected: 0, latencyMs: 0, estimatedCostUsd: 0 });
    return {
      summary: {
        ...totals,
        averageLatencyMs: totals.runs ? Math.round(totals.latencyMs / totals.runs) : 0,
        successRate: totals.runs ? Number((totals.succeeded / totals.runs).toFixed(4)) : 0,
        correctionRate: totals.runs ? Number((totals.corrected / totals.runs).toFixed(4)) : 0,
        estimatedCostUsd: Number(totals.estimatedCostUsd.toFixed(6)),
      },
      items: items.map((item) => ({
        ...item,
        estimatedCostUsd: item.estimatedCostUsd == null ? null : Number(item.estimatedCostUsd),
        employeeName: item.aiEmployee?.displayName ?? null,
        createdAt: item.createdAt.toISOString(),
      })),
    };
  }

  async recordCorrection(metricId: string, note: string, actor: AuthUser) {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const metric = await this.prisma.aiExecutionMetric.findFirst({ where: { id: metricId, tenantId } });
    if (!metric) throw new NotFoundException('AI execution metric not found');
    const correctionNote = typeof note === 'string' ? note.trim() : '';
    if (!correctionNote || correctionNote.length > 1000) {
      throw new BadRequestException('Correction note must contain 1-1000 characters');
    }
    const eventId = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.aiExecutionMetric.update({
        where: { id: metric.id },
        data: { corrected: true, correctionNote },
      });
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.execution_corrected',
        entityType: 'ai_execution_metric',
        entityId: metric.id,
        detail: { aiEmployeeId: metric.aiEmployeeId, skillId: metric.skillId, correctionNote },
      }, eventId, tx);
      return { updated, event };
    });
    this.audit.rememberEvent(result.event);
    return {
      id: result.updated.id,
      corrected: result.updated.corrected,
      correctionNote: result.updated.correctionNote,
    };
  }

  private async syncCuratedTemplates(): Promise<void> {
    for (const template of CURATED_AI_ROLE_TEMPLATES) {
      await this.prisma.$transaction(async (tx) => {
        const existing = await tx.aiRoleTemplate.findUnique({
          where: { code: template.code },
          select: { version: true },
        });
        await tx.aiRoleTemplate.upsert({
          where: { code: template.code },
          create: {
            code: template.code,
            displayName: template.displayName,
            description: template.description,
            instructions: template.instructions,
            allowedActionsJson: template.allowedActions,
            requiredPermissions: template.requiredPermissions,
            channelsJson: template.channels,
            defaultAutonomy: template.defaultAutonomy,
            capabilityNeedsJson: template.capabilityNeeds,
            evaluationSuiteJson: template.evaluationSuite,
            version: template.version,
            isCurated: true,
          },
          update: {
            displayName: template.displayName,
            description: template.description,
            instructions: template.instructions,
            allowedActionsJson: template.allowedActions,
            requiredPermissions: template.requiredPermissions,
            channelsJson: template.channels,
            defaultAutonomy: template.defaultAutonomy,
            capabilityNeedsJson: template.capabilityNeeds,
            evaluationSuiteJson: template.evaluationSuite,
            version: template.version,
            isCurated: true,
          },
        });
        if (existing && existing.version !== template.version) {
          await tx.aiEmployee.updateMany({
            where: { templateCode: template.code },
            data: {
              evaluationSuiteVersion: template.evaluationSuite.version,
              evaluationState: 'stale',
              configurationVersion: { increment: 1 },
            },
          });
        }
      });
    }
  }

  private toEmployeeSummary(employee: {
    id: string;
    templateCode: string;
    principalUserId: string;
    displayName: string;
    instructions: string;
    allowedActionsJson: unknown;
    channelsJson: unknown;
    autonomyMode: string;
    providerTaskClass: string;
    requiredEvaluation: boolean;
    evaluationSuiteVersion: string;
    evaluationState: string;
    configurationVersion: number;
    monthlyBudgetUsd: unknown;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
    template: { displayName: string; capabilityNeedsJson: unknown; evaluationSuiteJson: unknown };
    principalUser: { login: string; principalType: string; isActive: boolean };
  }) {
    return {
      id: employee.id,
      templateCode: employee.templateCode,
      templateName: employee.template.displayName,
      principalUserId: employee.principalUserId,
      principalLogin: employee.principalUser.login,
      principalType: employee.principalUser.principalType,
      displayName: employee.displayName,
      instructions: employee.instructions,
      allowedActions: this.readStrings(employee.allowedActionsJson),
      channels: this.readStrings(employee.channelsJson),
      autonomyMode: employee.autonomyMode,
      providerTaskClass: employee.providerTaskClass,
      requiredEvaluation: employee.requiredEvaluation,
      evaluationSuiteVersion: employee.evaluationSuiteVersion,
      evaluationState: employee.evaluationState,
      configurationVersion: employee.configurationVersion,
      monthlyBudgetUsd: employee.monthlyBudgetUsd == null ? null : Number(employee.monthlyBudgetUsd),
      isActive: employee.isActive && employee.principalUser.isActive,
      capabilityNeeds: employee.template.capabilityNeedsJson,
      evaluationSuite: employee.template.evaluationSuiteJson,
      createdAt: employee.createdAt.toISOString(),
      updatedAt: employee.updatedAt.toISOString(),
    };
  }

  private taskClassForSkill(skillId: SkillId): AiTaskClass {
    if (skillId === 'email_to_rfq' || skillId === 'claim_intake') return 'structured_extraction';
    if (skillId === 'quotation_draft') return 'drafting';
    return 'assistant';
  }

  private defaultTaskClass(raw: unknown): AiTaskClass {
    if (raw && typeof raw === 'object' && 'taskClasses' in raw) {
      const taskClasses = (raw as { taskClasses?: unknown }).taskClasses;
      if (Array.isArray(taskClasses)) {
        const first = taskClasses.find(isAiTaskClass);
        if (first) return first;
      }
    }
    return 'assistant';
  }

  private readEvaluationSuite(raw: unknown): { code: string; version: string; cases: string[] } {
    if (!raw || typeof raw !== 'object') throw new BadRequestException('AI template evaluation suite is invalid');
    const value = raw as { code?: unknown; version?: unknown; cases?: unknown };
    if (typeof value.code !== 'string' || typeof value.version !== 'string' || !Array.isArray(value.cases)) {
      throw new BadRequestException('AI template evaluation suite is invalid');
    }
    return { code: value.code, version: value.version, cases: this.readStrings(value.cases) };
  }

  private readStrings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  }

  private sameStrings(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  private normalizeStringSubset(
    value: string[] | undefined,
    allowed: string[],
    label: string,
  ): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 50 || value.some((item) => typeof item !== 'string')) {
      throw new BadRequestException(`${label} must be a string list`);
    }
    const normalized = [...new Set(value.map((item) => item.trim()))];
    if (normalized.some((item) => !item || item.length > 100 || !allowed.includes(item))) {
      throw new BadRequestException(`${label} must be a subset of the selected template`);
    }
    return normalized;
  }

  private assertDisplayName(value: string): void {
    if (!value || value.length > 120) {
      throw new BadRequestException('AI employee name must contain 1-120 characters');
    }
  }

  private assertInstructions(value: string): void {
    if (!value || value.length > 20_000) {
      throw new BadRequestException('AI employee instructions must contain 1-20000 characters');
    }
  }

  private assertEmployeeInputShape(input: {
    templateCode?: unknown;
    displayName?: unknown;
    instructions?: unknown;
    requiredEvaluation?: unknown;
    isActive?: unknown;
  }): void {
    if (!input || typeof input !== 'object') throw new BadRequestException('AI employee configuration is required');
    if (input.templateCode !== undefined && typeof input.templateCode !== 'string') {
      throw new BadRequestException('AI employee template code is invalid');
    }
    if (input.displayName !== undefined && typeof input.displayName !== 'string') {
      throw new BadRequestException('AI employee name is invalid');
    }
    if (input.instructions !== undefined && typeof input.instructions !== 'string') {
      throw new BadRequestException('AI employee instructions are invalid');
    }
    if (input.requiredEvaluation !== undefined && typeof input.requiredEvaluation !== 'boolean') {
      throw new BadRequestException('AI employee evaluation policy is invalid');
    }
    if (input.isActive !== undefined && typeof input.isActive !== 'boolean') {
      throw new BadRequestException('AI employee active flag is invalid');
    }
  }

  private isAutonomyMode(value: unknown): value is AiAutonomyMode {
    return typeof value === 'string' && (AUTONOMY_MODES as readonly string[]).includes(value);
  }

  private assertBudget(value: number | null | undefined): void {
    if (value != null && (!Number.isFinite(value) || value < 0 || value > 10_000_000)) {
      throw new BadRequestException('AI employee budget must be a non-negative finite number');
    }
  }

  private assertDatabase(): void {
    if (!this.prisma.connectionEnabled) throw new BadRequestException('Database not available');
  }
}
