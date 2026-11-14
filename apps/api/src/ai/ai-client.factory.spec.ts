import { ForbiddenException } from '@nestjs/common';
import { AiClientFactory } from './ai-client.factory';
import type { ResolvedAiProviderConfig } from './ai-provider.types';

const baseConfig: ResolvedAiProviderConfig = {
  providerProfileId: '11111111-1111-4111-8111-111111111111',
  providerCode: 'openai',
  providerKind: 'openai',
  displayName: 'OpenAI',
  apiKey: 'secret-that-must-not-be-returned-by-http',
  baseUrl: null,
  model: 'gpt-4o-mini',
  taskClass: 'assistant',
  supportsTools: true,
  credentialVersion: 1,
  inputCostPerMillionUsd: 0.15,
  outputCostPerMillionUsd: 0.6,
};

describe('AiClientFactory provider routing', () => {
  function setup(config: ResolvedAiProviderConfig = baseConfig, aiEnabled = true) {
    const prisma = {
      connectionEnabled: true,
      tenant: { findUnique: jest.fn().mockResolvedValue({ aiEnabled }) },
    };
    const providers = {
      resolveProvider: jest.fn().mockResolvedValue(config),
      estimateCost: jest.fn().mockReturnValue(0.000021),
    };
    const factory = new AiClientFactory(
      prisma as never,
      { getTenantId: () => 'tenant-a' } as never,
      providers as never,
    );
    return { factory, prisma, providers };
  }

  it('keeps the same client contract when a task route switches to an OpenAI-compatible endpoint', async () => {
    const compatible: ResolvedAiProviderConfig = {
      ...baseConfig,
      providerCode: 'local-llm',
      providerKind: 'openai_compatible',
      displayName: 'Local model server',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen3:8b',
      taskClass: 'structured_extraction',
      inputCostPerMillionUsd: null,
      outputCostPerMillionUsd: null,
    };
    const { factory, providers } = setup(compatible);

    const bundle = await factory.getClientBundle('structured_extraction');

    expect(bundle.config).toMatchObject({
      providerCode: 'local-llm',
      model: 'qwen3:8b',
      taskClass: 'structured_extraction',
    });
    expect(bundle.client.baseURL).toBe('http://127.0.0.1:11434/v1');
    expect(providers.resolveProvider).toHaveBeenCalledWith('structured_extraction');
  });

  it('creates an AI SDK chat model for the routed provider without exposing a different service contract', async () => {
    const { factory } = setup();
    const runtime = await factory.getLanguageModel('assistant');
    expect(runtime.config.providerCode).toBe('openai');
    expect(runtime.config.model).toBe('gpt-4o-mini');
    expect(runtime.model).toBeDefined();
  });

  it('blocks every provider when organization AI access is disabled', async () => {
    const { factory, providers } = setup(baseConfig, false);
    await expect(factory.getClientBundle('assistant')).rejects.toBeInstanceOf(ForbiddenException);
    expect(providers.resolveProvider).not.toHaveBeenCalled();
  });

  it('calculates cost through the same provider registry metadata used for routing', () => {
    const { factory, providers } = setup();
    expect(factory.estimateCost(baseConfig, 100, 10)).toBe(0.000021);
    expect(providers.estimateCost).toHaveBeenCalledWith(baseConfig, 100, 10);
  });
});
