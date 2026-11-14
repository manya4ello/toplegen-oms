import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../users/audit.service';
import type { AuthUser } from '../../auth/auth.types';
import type { AiAutonomyMode, AiInterventionReason } from './ai-employee.service';
import type { AgentRiskLevel, SkillId } from './agent.types';

interface RecordInvocationInput {
  principal: AuthUser;
  preparer: AuthUser;
  approverUserId?: string | null;
  aiEmployeeId?: string | null;
  autonomyMode: AiAutonomyMode | 'human_assisted';
  skillId: SkillId;
  inputSummary: string;
  toolCallsAttempted: string[];
  toolCallsExecuted: string[];
  toolCallsBlocked: string[];
  outputSummary: string;
  riskLevel: AgentRiskLevel;
  providerCode: string;
  model: string;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number | null;
  outcome: 'succeeded' | 'failed' | 'blocked' | 'needs_clarification';
  interventionReason?: AiInterventionReason | null;
}

@Injectable()
export class AgentAuditService {
  constructor(
    private readonly auditService: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  async recordInvocation(input: RecordInvocationInput): Promise<string> {
    const metricId = randomUUID();
    const auditEventId = randomUUID();
    const detail = {
      metricId,
      aiEmployeeId: input.aiEmployeeId ?? null,
      principalUserId: input.principal.id,
      principalLogin: input.principal.login,
      principalType: input.principal.principalType ?? 'human',
      preparerUserId: input.preparer.id,
      preparerLogin: input.preparer.login,
      approverUserId: input.approverUserId ?? null,
      autonomyMode: input.autonomyMode,
      skillId: input.skillId,
      inputSummary: input.inputSummary.slice(0, 200),
      toolCallsAttempted: input.toolCallsAttempted,
      toolCallsExecuted: input.toolCallsExecuted,
      toolCallsBlocked: input.toolCallsBlocked,
      outputSummary: input.outputSummary.slice(0, 200),
      riskLevel: input.riskLevel,
      providerCode: input.providerCode,
      model: input.model,
      durationMs: input.durationMs,
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
      estimatedCostUsd: input.estimatedCostUsd ?? null,
      outcome: input.outcome,
      interventionReason: input.interventionReason ?? null,
    };

    if (!this.prisma.connectionEnabled) {
      await this.auditService.recordEvent({
        actorUserId: input.principal.id,
        actorLogin: input.principal.login,
        action: 'agent.skill_invoked',
        entityType: 'agent_invocation',
        entityId: metricId,
        detail,
      });
      return metricId;
    }

    const event = await this.prisma.$transaction(async (tx) => {
      await tx.aiExecutionMetric.create({
        data: {
          id: metricId,
          tenantId: input.principal.tenantId,
          aiEmployeeId: input.aiEmployeeId ?? null,
          principalUserId: input.principal.id,
          preparerUserId: input.preparer.id,
          approverUserId: input.approverUserId ?? null,
          skillId: input.skillId,
          autonomyMode: input.autonomyMode,
          providerCode: input.providerCode,
          model: input.model,
          outcome: input.outcome,
          interventionReason: input.interventionReason ?? null,
          latencyMs: input.durationMs,
          inputTokens: input.inputTokens ?? null,
          outputTokens: input.outputTokens ?? null,
          estimatedCostUsd: input.estimatedCostUsd ?? null,
          auditEventId,
        },
      });
      return this.auditService.recordEventDurably({
        actorUserId: input.principal.id,
        actorLogin: input.principal.login,
        action: 'agent.skill_invoked',
        entityType: 'agent_invocation',
        entityId: metricId,
        entityLabel: input.skillId,
        detail,
      }, auditEventId, tx);
    });
    this.auditService.rememberEvent(event);
    return auditEventId;
  }
}
