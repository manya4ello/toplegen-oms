import { ForbiddenException, Injectable } from '@nestjs/common';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModel } from 'ai';
import OpenAI from 'openai';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AI_NO_REDIRECT_FETCH } from './ai-endpoint-policy.service';
import { AiProviderRegistryService } from './ai-provider-registry.service';
import type { AiTaskClass, ResolvedAiProviderConfig } from './ai-provider.types';

/** Internal runtime configuration. Raw credentials never cross an API boundary. */
export type TenantAiConfig = ResolvedAiProviderConfig;

@Injectable()
export class AiClientFactory {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly providers: AiProviderRegistryService,
  ) {}

  async getClient(taskClass: AiTaskClass = 'assistant'): Promise<OpenAI> {
    const config = await this.getTenantAiConfig(taskClass);
    return this.createSdkClient(config);
  }

  async getClientBundle(taskClass: AiTaskClass = 'assistant') {
    const config = await this.getTenantAiConfig(taskClass);
    return { client: this.createSdkClient(config), config };
  }

  async getLanguageModel(taskClass: AiTaskClass = 'assistant'): Promise<{
    model: LanguageModel;
    config: TenantAiConfig;
  }> {
    const config = await this.getTenantAiConfig(taskClass);
    const provider = createOpenAI({
      apiKey: config.apiKey,
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
      name: config.providerCode,
      fetch: AI_NO_REDIRECT_FETCH,
    });
    return { model: provider.chat(config.model), config };
  }

  async getTenantAiConfig(taskClass: AiTaskClass = 'assistant'): Promise<TenantAiConfig> {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prisma.connectionEnabled) throw new ForbiddenException('AI is not available');
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { aiEnabled: true },
    });
    if (!tenant?.aiEnabled) {
      throw new ForbiddenException(
        'AI is not enabled for your organization. An administrator must enable it in Settings → AI.',
      );
    }
    return this.providers.resolveProvider(taskClass);
  }

  async isAvailable(taskClass: AiTaskClass = 'assistant'): Promise<boolean> {
    try {
      await this.getTenantAiConfig(taskClass);
      return true;
    } catch {
      return false;
    }
  }

  estimateCost(config: TenantAiConfig, inputTokens?: number, outputTokens?: number): number | null {
    return this.providers.estimateCost(config, inputTokens, outputTokens);
  }

  private createSdkClient(config: TenantAiConfig): OpenAI {
    return new OpenAI({
      apiKey: config.apiKey,
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
      timeout: 30_000,
      maxRetries: 1,
      fetch: AI_NO_REDIRECT_FETCH,
    });
  }
}
