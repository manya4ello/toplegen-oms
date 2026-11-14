import type { AuthUser } from '../../auth/auth.types';
import { AgentAuditService } from './agent-audit.service';

const principal: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  login: 'ai.rfq.12345678',
  displayName: 'Delta RFQ specialist',
  roles: ['ai_employee'],
  permissions: ['ai.use', 'rfq.read'],
  principalType: 'ai',
};

const preparer: AuthUser = {
  id: '33333333-3333-4333-8333-333333333333',
  tenantId: principal.tenantId,
  login: 'manager@example.test',
  displayName: 'Manager',
  roles: ['sales_manager'],
  permissions: ['ai.use', 'rfq.read'],
  principalType: 'human',
};

describe('AgentAuditService durable metrics', () => {
  function setup(auditFailure = false) {
    const tx = { aiExecutionMetric: { create: jest.fn().mockResolvedValue({}) } };
    const prisma = {
      connectionEnabled: true,
      $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const audit = {
      recordEventDurably: auditFailure
        ? jest.fn().mockRejectedValue(new Error('audit unavailable'))
        : jest.fn().mockResolvedValue({ id: 'audit-event' }),
      rememberEvent: jest.fn(),
    };
    return { service: new AgentAuditService(audit as never, prisma as never), prisma, audit, tx };
  }

  const input = {
    principal,
    preparer,
    approverUserId: '44444444-4444-4444-8444-444444444444',
    aiEmployeeId: '55555555-5555-4555-8555-555555555555',
    autonomyMode: 'approval_required' as const,
    skillId: 'email_to_rfq' as const,
    inputSummary: 'Customer email',
    toolCallsAttempted: ['extractRfqDraft'],
    toolCallsExecuted: ['extractRfqDraft'],
    toolCallsBlocked: [],
    outputSummary: 'Draft ready',
    riskLevel: 'draft' as const,
    providerCode: 'local-llm',
    model: 'qwen3:8b',
    durationMs: 420,
    inputTokens: 100,
    outputTokens: 30,
    estimatedCostUsd: 0.0004,
    outcome: 'succeeded' as const,
    interventionReason: null,
  };

  it('persists principal, preparer, approver, latency, cost, provider, model, and outcome in one transaction', async () => {
    const { service, tx, audit } = setup();
    await expect(service.recordInvocation(input)).resolves.toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(tx.aiExecutionMetric.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        aiEmployeeId: input.aiEmployeeId,
        principalUserId: principal.id,
        preparerUserId: preparer.id,
        approverUserId: input.approverUserId,
        providerCode: 'local-llm',
        model: 'qwen3:8b',
        latencyMs: 420,
        estimatedCostUsd: 0.0004,
        outcome: 'succeeded',
      }),
    });
    expect(audit.recordEventDurably).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: principal.id,
      detail: expect.objectContaining({
        principalUserId: principal.id,
        preparerUserId: preparer.id,
        approverUserId: input.approverUserId,
      }),
    }), expect.any(String), tx);
  });

  it('does not acknowledge an invocation when durable audit persistence fails', async () => {
    const { service, audit } = setup(true);
    await expect(service.recordInvocation(input)).rejects.toThrow('audit unavailable');
    expect(audit.rememberEvent).not.toHaveBeenCalled();
  });
});
