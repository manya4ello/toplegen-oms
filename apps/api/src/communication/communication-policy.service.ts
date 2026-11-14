import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import {
  COMMUNICATION_AUTONOMY_MODES,
  COMMUNICATION_CHANNELS,
  COMMUNICATION_RISK_LEVELS,
  type CommunicationAutonomyMode,
  type CommunicationChannel,
  type CommunicationPolicyInput,
  type CommunicationRiskLevel,
  type ResolvedCommunicationPolicy,
} from './communication.types';

@Injectable()
export class CommunicationPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    return this.prisma.communicationPolicy.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: [
        { roleCode: 'asc' },
        { channel: 'asc' },
        { action: 'asc' },
        { riskLevel: 'asc' },
      ],
    });
  }

  async upsert(input: CommunicationPolicyInput, actor: AuthUser) {
    this.assertInput(input);
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new BadRequestException('Actor tenant does not match the active tenant');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const policy = await tx.communicationPolicy.upsert({
        where: {
          tenantId_roleCode_channel_action_riskLevel: {
            tenantId,
            roleCode: input.roleCode.trim(),
            channel: input.channel,
            action: input.action,
            riskLevel: input.riskLevel,
          },
        },
        update: {
          autonomyMode: input.autonomyMode,
          isActive: input.isActive ?? true,
        },
        create: {
          id: randomUUID(),
          tenantId,
          roleCode: input.roleCode.trim(),
          channel: input.channel,
          action: input.action,
          riskLevel: input.riskLevel,
          autonomyMode: input.autonomyMode,
          isActive: input.isActive ?? true,
        },
      });
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.policy_updated',
          entityType: 'communication_policy',
          entityId: policy.id,
          entityLabel: `${policy.roleCode}:${policy.channel}:${policy.action}:${policy.riskLevel}`,
          detail: {
            roleCode: policy.roleCode,
            channel: policy.channel,
            action: policy.action,
            riskLevel: policy.riskLevel,
            autonomyMode: policy.autonomyMode,
            isActive: policy.isActive,
          },
        },
        randomUUID(),
        tx,
      );
      return { policy, auditEvent };
    });
    this.audit.rememberEvent(result.auditEvent);
    return result.policy;
  }

  async resolve(
    actor: AuthUser,
    channel: CommunicationChannel,
    action: string,
    riskLevel: CommunicationRiskLevel,
  ): Promise<ResolvedCommunicationPolicy> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new BadRequestException('Actor tenant does not match the active tenant');
    }
    const roles = actor.roles.length ? actor.roles : ['*'];
    const rows = await this.prisma.communicationPolicy.findMany({
      where: {
        tenantId,
        isActive: true,
        roleCode: { in: [...roles, '*'] },
        channel: { in: [channel, '*'] },
        action: { in: [action, '*'] },
        riskLevel: { in: [riskLevel, '*'] },
      },
    });
    const autonomyOrder = new Map<CommunicationAutonomyMode, number>([
      ['read_only', 0],
      ['draft_only', 1],
      ['approval_required', 2],
      ['autonomous', 3],
    ]);
    const selected = rows.sort((left, right) => {
      const specificity = (row: typeof left) =>
        (row.roleCode === '*' ? 0 : 16) +
        (row.channel === '*' ? 0 : 8) +
        (row.action === '*' ? 0 : 4) +
        (row.riskLevel === '*' ? 0 : 2);
      return (
        specificity(right) - specificity(left) ||
        (autonomyOrder.get(left.autonomyMode as CommunicationAutonomyMode) ?? 0) -
          (autonomyOrder.get(right.autonomyMode as CommunicationAutonomyMode) ?? 0) ||
        left.id.localeCompare(right.id)
      );
    })[0];

    if (selected) {
      return {
        id: selected.id,
        roleCode: selected.roleCode,
        channel: selected.channel as CommunicationChannel | '*',
        action: selected.action,
        riskLevel: selected.riskLevel as CommunicationRiskLevel | '*',
        autonomyMode: selected.autonomyMode as CommunicationAutonomyMode,
        source: 'configured',
      };
    }

    return {
      id: null,
      roleCode: '*',
      channel,
      action,
      riskLevel,
      autonomyMode: riskLevel === 'normal' ? 'draft_only' : 'approval_required',
      source: 'safe_default',
    };
  }

  private assertInput(input: CommunicationPolicyInput): void {
    if (!input.roleCode?.trim() || input.roleCode.length > 100) {
      throw new BadRequestException('roleCode is required and must not exceed 100 characters');
    }
    if (input.channel !== '*' && !COMMUNICATION_CHANNELS.includes(input.channel)) {
      throw new BadRequestException('Unsupported communication channel');
    }
    if (input.riskLevel !== '*' && !COMMUNICATION_RISK_LEVELS.includes(input.riskLevel)) {
      throw new BadRequestException('Unsupported communication risk level');
    }
    if (!COMMUNICATION_AUTONOMY_MODES.includes(input.autonomyMode)) {
      throw new BadRequestException('Unsupported communication autonomy mode');
    }
    if (!['*', 'reply', 'alert', 'approval', 'delegation', 'capture'].includes(input.action)) {
      throw new BadRequestException('Unsupported communication action');
    }
  }
}
