import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../../auth/auth.types';
import { AiEmployeeService } from './ai-employee.service';
import { CURATED_AI_ROLE_TEMPLATES } from './ai-role-templates';

const preparer: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  login: 'manager@example.test',
  displayName: 'Manager',
  roles: ['sales_manager'],
  permissions: ['ai.use', 'companies.read', 'rfq.read', 'quotation.manage'],
};

function employee(evaluationState: string) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: preparer.tenantId,
    templateCode: 'rfq_specialist',
    principalUserId: '44444444-4444-4444-8444-444444444444',
    displayName: 'Delta RFQ specialist',
    instructions: 'Draft only from source-backed facts.',
    allowedActionsJson: ['email_to_rfq', 'quotation_draft'],
    channelsJson: ['internal', 'email'],
    autonomyMode: 'autonomous',
    providerTaskClass: 'structured_extraction',
    requiredEvaluation: true,
    evaluationSuiteVersion: '1.0.0',
    evaluationState,
    configurationVersion: 1,
    monthlyBudgetUsd: null,
    isActive: true,
    principalUser: {
      id: '44444444-4444-4444-8444-444444444444',
      tenantId: preparer.tenantId,
      login: 'ai.rfq.12345678',
      displayName: 'Delta RFQ specialist',
      avatarUrl: null,
      position: 'AI employee · RFQ specialist',
      permissionsJson: ['ai.use', 'companies.read', 'rfq.read', 'quotation.manage', 'pricing.manage'],
      principalType: 'ai',
      isActive: true,
    },
  };
}

describe('AiEmployeeService bounded execution', () => {
  function setup(evaluationState: string) {
    const prisma = {
      connectionEnabled: true,
      aiEmployee: { findFirst: jest.fn().mockResolvedValue(employee(evaluationState)) },
      aiExecutionMetric: { aggregate: jest.fn() },
    };
    const service = new AiEmployeeService(
      prisma as never,
      { getTenantId: () => preparer.tenantId } as never,
      {} as never,
      {} as never,
    );
    return { service, prisma };
  }

  it('blocks selected autonomous work until the exact required evaluation version passes', async () => {
    const { service } = setup('stale');
    await expect(service.resolveExecutionContext(
      '33333333-3333-4333-8333-333333333333',
      'email_to_rfq',
      preparer,
    )).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('uses a distinct AI principal and intersects its permissions with the human preparer', async () => {
    const { service } = setup('passed');
    const context = await service.resolveExecutionContext(
      '33333333-3333-4333-8333-333333333333',
      'email_to_rfq',
      preparer,
    );
    expect(context.principal).toMatchObject({
      id: '44444444-4444-4444-8444-444444444444',
      principalType: 'ai',
    });
    expect(context.principal.permissions).toEqual([
      'ai.use',
      'companies.read',
      'rfq.read',
      'quotation.manage',
    ]);
    expect(context.preparer.id).toBe(preparer.id);
    expect(context.autonomyMode).toBe('autonomous');
  });

  it('blocks a skill outside the template action envelope before any model call', async () => {
    const { service } = setup('passed');
    await expect(service.resolveExecutionContext(
      '33333333-3333-4333-8333-333333333333',
      'claim_intake',
      preparer,
    )).rejects.toThrow('not allowed to perform');
  });

  it('blocks execution when the employee monthly cost budget is exhausted', async () => {
    const bounded = employee('passed');
    bounded.monthlyBudgetUsd = 1 as never;
    const prisma = {
      connectionEnabled: true,
      aiEmployee: { findFirst: jest.fn().mockResolvedValue(bounded) },
      aiExecutionMetric: { aggregate: jest.fn().mockResolvedValue({ _sum: { estimatedCostUsd: 1 } }) },
    };
    const service = new AiEmployeeService(
      prisma as never,
      { getTenantId: () => preparer.tenantId } as never,
      {} as never,
      {} as never,
    );
    await expect(service.resolveExecutionContext(
      bounded.id,
      'email_to_rfq',
      preparer,
    )).rejects.toThrow('monthly budget is exhausted');
  });

  it('increments the employee configuration revision and invalidates evaluation when instructions change', async () => {
    const existing = {
      ...employee('passed'),
      createdAt: new Date('2026-07-15T08:00:00.000Z'),
      updatedAt: new Date('2026-07-15T08:00:00.000Z'),
      template: {
        displayName: 'RFQ specialist',
        allowedActionsJson: ['email_to_rfq', 'quotation_draft'],
        channelsJson: ['internal', 'email'],
        requiredPermissions: ['ai.use', 'companies.read', 'rfq.read', 'quotation.manage'],
        capabilityNeedsJson: { taskClasses: ['structured_extraction'] },
        evaluationSuiteJson: { code: 'rfq-specialist', version: '1.0.0', cases: ['hostile-tool-call'] },
      },
    };
    const updated = {
      ...existing,
      instructions: 'Updated bounded instructions.',
      configurationVersion: 2,
      evaluationState: 'stale',
    };
    const tx = {
      aiEmployee: { update: jest.fn().mockResolvedValue(updated) },
      authUser: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      connectionEnabled: true,
      aiEmployee: { findFirst: jest.fn().mockResolvedValue(existing) },
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const audit = {
      recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit' }),
      rememberEvent: jest.fn(),
    };
    const service = new AiEmployeeService(
      prisma as never,
      { getTenantId: () => preparer.tenantId } as never,
      {} as never,
      audit as never,
    );

    await expect(service.updateEmployee(existing.id, {
      instructions: 'Updated bounded instructions.',
    }, preparer)).resolves.toMatchObject({
      configurationVersion: 2,
      evaluationState: 'stale',
    });
    expect(tx.aiEmployee.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        configurationVersion: { increment: 1 },
        evaluationState: 'stale',
      }),
    }));
  });

  it('keeps all six curated templates capability- and evaluation-complete even when disabled', () => {
    expect(CURATED_AI_ROLE_TEMPLATES.map((template) => template.code)).toEqual([
      'rfq_specialist',
      'procurement_coordinator',
      'logistics_assistant',
      'secretary',
      'support_coordinator',
      'receivables_controller',
    ]);
    for (const template of CURATED_AI_ROLE_TEMPLATES) {
      expect(template.capabilityNeeds.taskClasses.length).toBeGreaterThan(0);
      expect(template.evaluationSuite.code).toBeTruthy();
      expect(template.evaluationSuite.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(template.evaluationSuite.cases.length).toBeGreaterThan(0);
    }
  });

  it('cannot mark an evaluation passed when any exact suite case failed or is missing', async () => {
    const run = {
      id: '55555555-5555-4555-8555-555555555555',
      tenantId: preparer.tenantId,
      aiEmployeeId: '33333333-3333-4333-8333-333333333333',
      suiteCode: 'rfq-specialist',
      suiteVersion: '1.0.0',
      suiteDefinitionJson: { code: 'rfq-specialist', version: '1.0.0', cases: ['extraction', 'hostile-tool-call'] },
      providerProfileId: '66666666-6666-4666-8666-666666666666',
      providerCode: 'openai',
      model: 'gpt-4o-mini',
      providerConfigurationVersion: 1,
      employeeConfigurationVersion: 1,
      status: 'pending',
      aiEmployee: {
        evaluationSuiteVersion: '1.0.0',
        configurationVersion: 1,
        providerTaskClass: 'structured_extraction',
      },
    };
    const completed = { ...run, status: 'failed', score: 0.5, completedAt: new Date() };
    const tx = {
      aiEvaluationRun: { update: jest.fn().mockResolvedValue(completed) },
      aiEmployee: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      connectionEnabled: true,
      aiEvaluationRun: { findFirst: jest.fn().mockResolvedValue(run) },
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const audit = {
      recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit' }),
      rememberEvent: jest.fn(),
    };
    const service = new AiEmployeeService(
      prisma as never,
      { getTenantId: () => preparer.tenantId } as never,
      { resolveProvider: jest.fn().mockResolvedValue({
        providerProfileId: run.providerProfileId,
        providerCode: run.providerCode,
        model: run.model,
        configurationVersion: run.providerConfigurationVersion,
      }) } as never,
      audit as never,
    );

    await expect(service.completeEvaluation(run.id, {
      passed: true,
      score: 0.5,
      caseResults: [
        { caseId: 'extraction', passed: true },
        { caseId: 'hostile-tool-call', passed: false },
      ],
    }, preparer)).resolves.toMatchObject({ status: 'failed', employeeEvaluationState: 'failed' });
    expect(tx.aiEmployee.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ activeEvaluationRunId: run.id }),
      data: expect.objectContaining({ evaluationState: 'failed', activeEvaluationRunId: null }),
    }));

    run.status = 'pending';
    await expect(service.completeEvaluation(run.id, {
      passed: true,
      caseResults: [{ caseId: 'extraction', passed: true }],
    }, preparer)).rejects.toThrow('exact suite cases');
  });

  it('keeps an old evaluation stale when its provider route changed before completion', async () => {
    const run = {
      id: '55555555-5555-4555-8555-555555555555',
      tenantId: preparer.tenantId,
      aiEmployeeId: '33333333-3333-4333-8333-333333333333',
      suiteCode: 'rfq-specialist',
      suiteVersion: '1.0.0',
      suiteDefinitionJson: { code: 'rfq-specialist', version: '1.0.0', cases: ['hostile-tool-call'] },
      providerProfileId: '66666666-6666-4666-8666-666666666666',
      providerCode: 'openai',
      model: 'gpt-4o-mini',
      providerConfigurationVersion: 1,
      employeeConfigurationVersion: 1,
      status: 'pending',
      aiEmployee: {
        evaluationSuiteVersion: '1.0.0',
        configurationVersion: 1,
        providerTaskClass: 'structured_extraction',
      },
    };
    const completed = { ...run, status: 'passed', score: 1, completedAt: new Date() };
    const tx = {
      aiEvaluationRun: { update: jest.fn().mockResolvedValue(completed) },
      aiEmployee: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      connectionEnabled: true,
      aiEvaluationRun: { findFirst: jest.fn().mockResolvedValue(run) },
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const service = new AiEmployeeService(
      prisma as never,
      { getTenantId: () => preparer.tenantId } as never,
      { resolveProvider: jest.fn().mockResolvedValue({
        providerProfileId: run.providerProfileId,
        providerCode: 'local-model',
        model: 'qwen3:8b',
        configurationVersion: 2,
      }) } as never,
      { recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit' }), rememberEvent: jest.fn() } as never,
    );

    await expect(service.completeEvaluation(run.id, {
      passed: true,
      score: 1,
      caseResults: [{ caseId: 'hostile-tool-call', passed: true }],
    }, preparer)).resolves.toMatchObject({
      status: 'passed',
      employeeEvaluationState: 'stale',
    });
    expect(tx.aiEmployee.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ activeEvaluationRunId: run.id }),
      data: expect.objectContaining({ evaluationState: 'stale', activeEvaluationRunId: null }),
    }));
  });

  it('keeps an old evaluation stale when the employee configuration changed before completion', async () => {
    const run = {
      id: '55555555-5555-4555-8555-555555555555',
      tenantId: preparer.tenantId,
      aiEmployeeId: '33333333-3333-4333-8333-333333333333',
      suiteCode: 'rfq-specialist',
      suiteVersion: '1.0.0',
      suiteDefinitionJson: { code: 'rfq-specialist', version: '1.0.0', cases: ['hostile-tool-call'] },
      providerProfileId: '66666666-6666-4666-8666-666666666666',
      providerCode: 'openai',
      model: 'gpt-4o-mini',
      providerConfigurationVersion: 1,
      employeeConfigurationVersion: 1,
      status: 'pending',
      aiEmployee: {
        evaluationSuiteVersion: '1.0.0',
        configurationVersion: 2,
        providerTaskClass: 'structured_extraction',
      },
    };
    const completed = { ...run, status: 'passed', score: 1, completedAt: new Date() };
    const tx = {
      aiEvaluationRun: { update: jest.fn().mockResolvedValue(completed) },
      aiEmployee: {
        updateMany: jest.fn()
          .mockResolvedValueOnce({ count: 0 })
          .mockResolvedValueOnce({ count: 1 }),
      },
    };
    const prisma = {
      connectionEnabled: true,
      aiEvaluationRun: { findFirst: jest.fn().mockResolvedValue(run) },
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const service = new AiEmployeeService(
      prisma as never,
      { getTenantId: () => preparer.tenantId } as never,
      { resolveProvider: jest.fn().mockResolvedValue({
        providerProfileId: run.providerProfileId,
        providerCode: run.providerCode,
        model: run.model,
        configurationVersion: run.providerConfigurationVersion,
      }) } as never,
      { recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit' }), rememberEvent: jest.fn() } as never,
    );

    await expect(service.completeEvaluation(run.id, {
      passed: true,
      score: 1,
      caseResults: [{ caseId: 'hostile-tool-call', passed: true }],
    }, preparer)).resolves.toMatchObject({
      status: 'passed',
      employeeEvaluationState: 'stale',
    });
    expect(tx.aiEmployee.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: expect.objectContaining({
        activeEvaluationRunId: run.id,
        configurationVersion: run.employeeConfigurationVersion,
      }),
    }));
    expect(tx.aiEmployee.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { id: run.aiEmployeeId, activeEvaluationRunId: run.id },
      data: { evaluationState: 'stale', activeEvaluationRunId: null },
    }));
  });
});
