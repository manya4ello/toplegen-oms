import type { AuthUser } from '../auth/auth.types';
import { CommunicationPolicyService } from './communication-policy.service';

describe('CommunicationPolicyService', () => {
  const actor: AuthUser = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'tenant-1',
    login: 'sales@example.test',
    displayName: 'Sales Manager',
    roles: ['sales_manager'],
    permissions: [],
  };

  function service(rows: Array<Record<string, unknown>>) {
    return new CommunicationPolicyService(
      {
        communicationPolicy: {
          findMany: jest.fn().mockResolvedValue(rows),
        },
      } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    );
  }

  it('selects the most specific role, channel, action and risk policy', async () => {
    const policy = service([
      {
        id: 'wildcard',
        roleCode: '*',
        channel: '*',
        action: '*',
        riskLevel: '*',
        autonomyMode: 'read_only',
      },
      {
        id: 'exact',
        roleCode: 'sales_manager',
        channel: 'telegram',
        action: 'reply',
        riskLevel: 'urgent',
        autonomyMode: 'approval_required',
      },
    ]);

    await expect(policy.resolve(actor, 'telegram', 'reply', 'urgent')).resolves.toEqual(
      expect.objectContaining({
        id: 'exact',
        autonomyMode: 'approval_required',
        source: 'configured',
      }),
    );
  });

  it('uses the most restrictive equally specific policy across multiple roles', async () => {
    const multiRoleActor = {
      ...actor,
      roles: ['sales_manager', 'director'],
    };
    const policy = service([
      {
        id: 'sales-autonomous',
        roleCode: 'sales_manager',
        channel: 'telegram',
        action: 'reply',
        riskLevel: 'urgent',
        autonomyMode: 'autonomous',
      },
      {
        id: 'director-approval',
        roleCode: 'director',
        channel: 'telegram',
        action: 'reply',
        riskLevel: 'urgent',
        autonomyMode: 'approval_required',
      },
    ]);

    await expect(
      policy.resolve(multiRoleActor, 'telegram', 'reply', 'urgent'),
    ).resolves.toEqual(
      expect.objectContaining({
        id: 'director-approval',
        autonomyMode: 'approval_required',
      }),
    );
  });

  it.each([
    ['normal', 'draft_only'],
    ['attention', 'approval_required'],
    ['urgent', 'approval_required'],
  ] as const)('uses a safe default for %s risk', async (riskLevel, autonomyMode) => {
    await expect(service([]).resolve(actor, 'email', 'reply', riskLevel)).resolves.toEqual(
      expect.objectContaining({ autonomyMode, source: 'safe_default' }),
    );
  });

  it('audits policy changes with their full decision scope', async () => {
    const auditEvent = { id: 'audit-1' };
    const recordEventDurably = jest.fn().mockResolvedValue(auditEvent);
    const rememberEvent = jest.fn();
    const upsert = jest.fn().mockResolvedValue({
      id: 'policy-1',
      roleCode: 'sales_manager',
      channel: 'telegram',
      action: 'reply',
      riskLevel: 'urgent',
      autonomyMode: 'approval_required',
      isActive: true,
    });
    const prisma = {
      communicationPolicy: { upsert },
      $transaction: jest.fn(async (work: (tx: unknown) => unknown) => work(prisma)),
    };
    const policy = new CommunicationPolicyService(
      prisma as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { recordEventDurably, rememberEvent } as never,
    );

    await policy.upsert(
      {
        roleCode: 'sales_manager',
        channel: 'telegram',
        action: 'reply',
        riskLevel: 'urgent',
        autonomyMode: 'approval_required',
      },
      actor,
    );

    expect(recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'communication.policy_updated',
        actorUserId: actor.id,
        detail: expect.objectContaining({
          channel: 'telegram',
          riskLevel: 'urgent',
          autonomyMode: 'approval_required',
        }),
      }),
      expect.any(String),
      prisma,
    );
    expect(rememberEvent).toHaveBeenCalledWith(auditEvent);
  });
});
