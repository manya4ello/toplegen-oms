import type { AuthUser } from '../auth/auth.types';
import { decryptCredentials, encryptCredentials } from '../integrations/config/credentials.util';
import { AiEndpointPolicyService } from './ai-endpoint-policy.service';
import { AiProviderRegistryService } from './ai-provider-registry.service';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  login: 'admin@example.test',
  displayName: 'Admin',
  roles: ['system_admin'],
  permissions: ['settings.read', 'settings.manage'],
};

function profile(overrides: Record<string, unknown> = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: actor.tenantId,
    code: 'local',
    displayName: 'Local model',
    kind: 'openai_compatible',
    integrationProvider: 'ai:local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:8b',
    networkPolicy: 'allow_private',
    supportsTools: true,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    isActive: true,
    credentialVersion: 1,
    configurationVersion: 1,
    lastTestedAt: new Date('2026-07-15T08:00:00.000Z'),
    lastTestOk: true,
    lastTestError: null,
    createdAt: new Date('2026-07-15T08:00:00.000Z'),
    updatedAt: new Date('2026-07-15T08:00:00.000Z'),
    ...overrides,
  };
}

describe('AiProviderRegistryService security and route changes', () => {
  const originalSecret = process.env.INTEGRATION_SECRET;

  afterEach(() => {
    process.env.INTEGRATION_SECRET = originalSecret;
    jest.restoreAllMocks();
  });

  function setup(existingProfile: ReturnType<typeof profile> | null = null, existingCredential?: string) {
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const createdProfile = profile();
    const prisma = {
      connectionEnabled: true,
      aiProviderProfile: {
        findFirst: jest.fn().mockResolvedValue(existingProfile),
        findUnique: jest.fn().mockResolvedValue(existingProfile),
        create: jest.fn().mockResolvedValue(createdProfile),
        update: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...createdProfile, ...data })),
      },
      integrationConfig: {
        findUnique: jest.fn().mockResolvedValue(existingCredential ? {
          provider: existingProfile?.integrationProvider ?? 'ai:local',
          isActive: true,
          credentialsJson: existingCredential,
        } : null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      aiEmployee: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    };
    const audit = {
      recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      rememberEvent: jest.fn(),
      recordEvent: jest.fn(),
    };
    const service = new AiProviderRegistryService(
      prisma as never,
      { getTenantId: () => actor.tenantId } as never,
      new AiEndpointPolicyService(),
      audit as never,
    );
    const testCandidate = jest.spyOn(service as never, 'testCandidate' as never).mockResolvedValue(undefined as never);
    return { service, prisma, audit, testCandidate };
  }

  it('loads text model IDs from the fixed OpenAI endpoint using the selected tenant profile', async () => {
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const upstream = jest.spyOn(global, 'fetch').mockResolvedValue(Response.json({
      object: 'list', data: ['gpt-6-luna', 'gpt-7-example', 'gpt-4o-audio-preview', 'text-embedding-3-small'].map(id => ({ id })),
    }));
    const selected = profile({ kind: 'openai' });
    const { service, prisma } = setup(selected, encryptCredentials({ apiKey: 'fixture-model-list-key' }));
    expect(await service.listOpenAiModels(selected.id)).toEqual({ models: ['gpt-6-luna', 'gpt-7-example'] });
    expect(prisma.aiProviderProfile.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: selected.id, tenantId: actor.tenantId, kind: 'openai', isActive: true },
    }));
    expect(String(upstream.mock.calls[0]?.[0])).toBe('https://api.openai.com/v1/models');
  });

  it('stores credentials encrypted, returns only redacted state, and never includes the secret in audit detail', async () => {
    const { service, prisma, audit } = setup();
    const result = await service.saveProvider({
      code: 'local',
      displayName: 'Local model',
      kind: 'openai_compatible',
      apiKey: 'local-secret-token',
      baseUrl: 'http://127.0.0.1:11434/v1',
      defaultModel: 'qwen3:8b',
      networkPolicy: 'allow_private',
      supportsTools: true,
    }, actor);

    const encrypted = prisma.integrationConfig.upsert.mock.calls[0]?.[0].create.credentialsJson as string;
    expect(encrypted).not.toContain('local-secret-token');
    expect(decryptCredentials<{ apiKey: string }>(encrypted)).toEqual({ apiKey: 'local-secret-token' });
    expect(result).not.toHaveProperty('apiKey');
    expect(result).toMatchObject({ credentialConfigured: true, credentialVersion: 1 });
    expect(JSON.stringify(audit.recordEventDurably.mock.calls)).not.toContain('local-secret-token');
  });

  it('rotates a credential by incrementing its version while preserving the provider identity', async () => {
    const existing = profile();
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const { service, prisma } = setup(existing, encryptCredentials({ apiKey: 'old-secret' }));
    const result = await service.saveProvider({
      id: existing.id,
      code: existing.code,
      displayName: existing.displayName,
      kind: 'openai_compatible',
      apiKey: 'new-secret',
      baseUrl: existing.baseUrl,
      defaultModel: existing.defaultModel,
      networkPolicy: 'allow_private',
    }, actor);

    const encrypted = prisma.integrationConfig.upsert.mock.calls[0]?.[0].update.credentialsJson as string;
    expect(decryptCredentials<{ apiKey: string }>(encrypted)).toEqual({ apiKey: 'new-secret' });
    expect(result.credentialVersion).toBe(2);
    expect(result.configurationVersion).toBe(1);
  });

  it('invalidates evaluations and warns when an execution-affecting provider setting changes', async () => {
    const existing = profile();
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const { service, prisma } = setup(existing, encryptCredentials({ apiKey: 'same-secret' }));
    prisma.aiEmployee.updateMany.mockResolvedValue({ count: 2 });

    const result = await service.saveProvider({
      id: existing.id,
      code: existing.code,
      displayName: existing.displayName,
      kind: 'openai_compatible',
      baseUrl: existing.baseUrl,
      defaultModel: 'qwen3:14b',
      networkPolicy: 'allow_private',
      supportsTools: true,
    }, actor);

    expect(result.configurationVersion).toBe(2);
    expect(result.warning).toContain('2 AI employee');
    expect(prisma.aiEmployee.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        evaluationState: 'stale',
        configurationVersion: { increment: 1 },
      }),
    }));
  });

  it('rejects attempts to change the stable provider code', async () => {
    const existing = profile();
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const { service } = setup(existing, encryptCredentials({ apiKey: 'same-secret' }));

    await expect(service.saveProvider({
      id: existing.id,
      code: 'renamed-provider',
      displayName: existing.displayName,
      kind: 'openai_compatible',
      baseUrl: existing.baseUrl,
      defaultModel: existing.defaultModel,
      networkPolicy: 'allow_private',
    }, actor)).rejects.toThrow('Provider code cannot be changed');
  });

  it('records a successful connectivity test atomically with the provider state', async () => {
    const existing = profile();
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const { service, prisma, audit } = setup(existing, encryptCredentials({ apiKey: 'same-secret' }));

    await expect(service.testProvider(existing.id, actor)).resolves.toMatchObject({ ok: true });

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.aiProviderProfile.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastTestOk: true, lastTestError: null }),
    }));
    expect(audit.recordEventDurably).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.objectContaining({ providerCode: existing.code, ok: true, error: null }),
    }), expect.any(String), prisma);
  });

  it('records a failed connectivity test without leaking the provider error', async () => {
    const existing = profile();
    process.env.INTEGRATION_SECRET = 'test-ai-provider-secret-123';
    const { service, prisma, audit, testCandidate } = setup(existing, encryptCredentials({ apiKey: 'same-secret' }));
    testCandidate.mockRejectedValue(new Error('secret upstream detail') as never);

    await expect(service.testProvider(existing.id, actor)).rejects.toThrow('AI provider connectivity test failed');

    expect(prisma.aiProviderProfile.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        lastTestOk: false,
        lastTestError: 'AI provider connectivity test failed',
      }),
    }));
    expect(audit.recordEventDurably).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.objectContaining({
        providerCode: existing.code,
        ok: false,
        error: 'AI provider connectivity test failed',
      }),
    }), expect.any(String), prisma);
    expect(JSON.stringify(audit.recordEventDurably.mock.calls)).not.toContain('secret upstream detail');
  });

  it('blocks metadata endpoints before testing or writing any credential', async () => {
    const { service, prisma } = setup();
    await expect(service.saveProvider({
      code: 'metadata',
      displayName: 'Unsafe endpoint',
      kind: 'openai_compatible',
      apiKey: 'secret',
      baseUrl: 'http://169.254.169.254/latest/meta-data',
      defaultModel: 'model',
      networkPolicy: 'allow_private',
    }, actor)).rejects.toThrow('metadata network policy');
    expect(prisma.integrationConfig.upsert).not.toHaveBeenCalled();
  });

  it('marks affected employees stale and returns the exact evaluation suite when a model route changes', async () => {
    const providerRow = profile({ id: '55555555-5555-4555-8555-555555555555', code: 'openai', displayName: 'OpenAI', kind: 'openai', baseUrl: null });
    const route = {
      id: '66666666-6666-4666-8666-666666666666',
      tenantId: actor.tenantId,
      taskClass: 'structured_extraction',
      providerProfileId: providerRow.id,
      model: 'gpt-4o',
      updatedAt: new Date(),
    };
    const prisma = {
      connectionEnabled: true,
      aiProviderProfile: { findFirst: jest.fn().mockResolvedValue(providerRow) },
      aiProviderRoute: {
        findUnique: jest.fn().mockResolvedValue({ ...route, model: 'gpt-4o-mini' }),
        upsert: jest.fn().mockResolvedValue(route),
      },
      aiEmployee: {
        findMany: jest.fn().mockResolvedValue([{
          id: '77777777-7777-4777-8777-777777777777',
          displayName: 'Delta RFQ specialist',
          requiredEvaluation: true,
          template: { evaluationSuiteJson: { code: 'rfq-specialist', version: '1.0.0', cases: ['hostile-tool-call'] } },
        }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    };
    const audit = {
      recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-route' }),
      rememberEvent: jest.fn(),
    };
    const service = new AiProviderRegistryService(
      prisma as never,
      { getTenantId: () => actor.tenantId } as never,
      new AiEndpointPolicyService(),
      audit as never,
    );

    const result = await service.setRoute('structured_extraction', {
      providerProfileId: providerRow.id,
      model: 'gpt-4o',
    }, actor);

    expect(prisma.aiEmployee.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        evaluationState: 'stale',
        configurationVersion: { increment: 1 },
      }),
    }));
    expect(result.warning).toContain('require re-evaluation');
    expect(result.affectedEmployees).toEqual([expect.objectContaining({
      displayName: 'Delta RFQ specialist',
      evaluationSuite: expect.objectContaining({ code: 'rfq-specialist', version: '1.0.0' }),
    })]);
  });
});
