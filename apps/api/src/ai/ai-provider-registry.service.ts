import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import OpenAI from 'openai';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { decryptCredentials, encryptCredentials } from '../integrations/config/credentials.util';
import { AuditService } from '../users/audit.service';
import { buildChatCompletionTuning } from './ai-chat-parameters';
import { AI_NO_REDIRECT_FETCH, AiEndpointPolicyService } from './ai-endpoint-policy.service';
import {
  type AiNetworkPolicy,
  type AiProviderRouteSummary,
  type AiProviderSummary,
  type AiProviderUpsertInput,
  type AiTaskClass,
  type ResolvedAiProviderConfig,
  isAiNetworkPolicy,
  isAiProviderKind,
  isAiTaskClass,
} from './ai-provider.types';

interface StoredAiCredential {
  apiKey: string;
  model?: string;
}

@Injectable()
export class AiProviderRegistryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly endpointPolicy: AiEndpointPolicyService,
    private readonly audit: AuditService,
  ) {}

  async listProviders(): Promise<AiProviderSummary[]> {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    await this.ensureLegacyOpenAiProfile(tenantId);
    const profiles = await this.prisma.aiProviderProfile.findMany({
      where: { tenantId },
      orderBy: [{ isActive: 'desc' }, { displayName: 'asc' }],
    });
    const keys = profiles.map((profile) => profile.integrationProvider);
    const configs = await this.prisma.integrationConfig.findMany({
      where: { tenantId, provider: { in: keys } },
      select: { provider: true, isActive: true },
    });
    const configured = new Map(configs.map((row) => [row.provider, row.isActive]));
    return profiles.map((profile) => this.toSummary(profile, configured.get(profile.integrationProvider) === true));
  }

  async listRoutes(): Promise<AiProviderRouteSummary[]> {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const routes = await this.prisma.aiProviderRoute.findMany({
      where: { tenantId },
      include: { providerProfile: true },
      orderBy: { taskClass: 'asc' },
    });
    return routes.map((route) => ({
      id: route.id,
      taskClass: route.taskClass as AiTaskClass,
      providerProfileId: route.providerProfileId,
      providerCode: route.providerProfile.code,
      providerDisplayName: route.providerProfile.displayName,
      model: route.model,
      updatedAt: route.updatedAt.toISOString(),
    }));
  }

  async listOpenAiModels(id: string): Promise<{ models: string[] }> {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const profile = await this.prisma.aiProviderProfile.findFirst({
      where: { tenantId, id, kind: 'openai', isActive: true },
      select: { integrationProvider: true },
    });
    if (!profile) throw new NotFoundException('Active OpenAI provider not found');
    const row = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider: profile.integrationProvider } },
    });
    if (!row?.isActive) throw new BadRequestException('AI provider credential is not configured');
    try {
      const { apiKey } = decryptCredentials<StoredAiCredential>(row.credentialsJson);
      const client = new OpenAI({
        apiKey, baseURL: 'https://api.openai.com/v1', fetch: AI_NO_REDIRECT_FETCH,
        timeout: 8_000, maxRetries: 0,
      });
      const page = await client.models.list();
      // The Models API lists all modalities and does not expose endpoint capabilities.
      const models = page.data.map(({ id }) => id).filter(id =>
        /^gpt-\d/i.test(id) && !/-(?:audio|realtime|transcribe|tts|codex|pro|search|image|deep-research)(?:-|$)/i.test(id),
      );
      return { models: [...new Set(models)].sort() };
    } catch (error) {
      throw new BadRequestException(this.safeConnectionError(error));
    }
  }

  async saveProvider(
    rawInput: AiProviderUpsertInput,
    actor: AuthUser,
    options: { testConnection?: boolean } = {},
  ): Promise<AiProviderSummary> {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const input = this.validateProviderInput(rawInput);
    const existing = input.id
      ? await this.prisma.aiProviderProfile.findFirst({ where: { id: input.id, tenantId } })
      : await this.prisma.aiProviderProfile.findUnique({ where: { tenantId_code: { tenantId, code: input.code } } });
    if (input.id && !existing) throw new NotFoundException('AI provider profile not found');
    if (existing && existing.code !== input.code) {
      throw new BadRequestException('Provider code cannot be changed');
    }

    const integrationProvider = existing?.integrationProvider
      ?? (input.kind === 'openai' && input.code === 'openai' ? 'openai' : `ai:${input.code}`);
    const existingConfig = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider: integrationProvider } },
    });
    let existingCredential: StoredAiCredential | null = null;
    if (existingConfig) {
      try {
        existingCredential = decryptCredentials<StoredAiCredential>(existingConfig.credentialsJson);
      } catch {
        existingCredential = null;
      }
    }

    const apiKey = input.apiKey?.trim() || existingCredential?.apiKey;
    if (!apiKey) throw new BadRequestException('API key is required');
    const baseUrl = input.kind === 'openai' ? null : input.baseUrl;
    if (baseUrl) await this.endpointPolicy.assertAllowed(baseUrl, input.networkPolicy);

    if (options.testConnection !== false) {
      await this.testCandidate({
        apiKey,
        baseUrl,
        model: input.defaultModel,
        networkPolicy: input.networkPolicy,
      });
    }

    const credentialChanged = !!input.apiKey?.trim() && input.apiKey.trim() !== existingCredential?.apiKey;
    const credentialVersion = existing ? existing.credentialVersion + (credentialChanged ? 1 : 0) : 1;
    const configurationChanged = !!existing && (
      existing.kind !== input.kind
      || existing.baseUrl !== baseUrl
      || existing.defaultModel !== input.defaultModel
      || existing.networkPolicy !== input.networkPolicy
      || existing.supportsTools !== input.supportsTools
    );
    const configurationVersion = existing
      ? existing.configurationVersion + (configurationChanged ? 1 : 0)
      : 1;
    const eventId = randomUUID();
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.integrationConfig.upsert({
        where: { tenantId_provider: { tenantId, provider: integrationProvider } },
        create: {
          tenantId,
          provider: integrationProvider,
          credentialsJson: encryptCredentials({ apiKey }),
          isActive: input.isActive,
          lastTestedAt: options.testConnection === false ? null : now,
          lastTestOk: options.testConnection === false ? null : true,
        },
        update: {
          credentialsJson: encryptCredentials({ apiKey }),
          isActive: input.isActive,
          ...(options.testConnection === false ? {} : { lastTestedAt: now, lastTestOk: true }),
        },
      });

      const profile = existing
        ? await tx.aiProviderProfile.update({
            where: { id: existing.id },
            data: {
              displayName: input.displayName,
              kind: input.kind,
              baseUrl,
              defaultModel: input.defaultModel,
              networkPolicy: input.networkPolicy,
              supportsTools: input.supportsTools,
              inputCostPerMillionUsd: input.inputCostPerMillionUsd,
              outputCostPerMillionUsd: input.outputCostPerMillionUsd,
              isActive: input.isActive,
              credentialVersion,
              configurationVersion,
              ...(options.testConnection === false
                ? {}
                : { lastTestedAt: now, lastTestOk: true, lastTestError: null }),
            },
          })
        : await tx.aiProviderProfile.create({
            data: {
              tenantId,
              code: input.code,
              displayName: input.displayName,
              kind: input.kind,
              integrationProvider,
              baseUrl,
              defaultModel: input.defaultModel,
              networkPolicy: input.networkPolicy,
              supportsTools: input.supportsTools,
              inputCostPerMillionUsd: input.inputCostPerMillionUsd,
              outputCostPerMillionUsd: input.outputCostPerMillionUsd,
              isActive: input.isActive,
              credentialVersion,
              configurationVersion,
              ...(options.testConnection === false
                ? {}
                : { lastTestedAt: now, lastTestOk: true, lastTestError: null }),
            },
          });

      const affectedEmployees = configurationChanged
        ? await tx.aiEmployee.updateMany({
            where: { tenantId, isActive: true },
            data: { evaluationState: 'stale', configurationVersion: { increment: 1 } },
          })
        : { count: 0 };
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: credentialChanged ? 'ai.provider_credential_rotated' : 'ai.provider_saved',
        entityType: 'ai_provider_profile',
        entityId: profile.id,
        entityLabel: profile.displayName,
        detail: {
          providerCode: profile.code,
          providerKind: profile.kind,
          model: profile.defaultModel,
          networkPolicy: profile.networkPolicy,
          credentialVersion,
          configurationVersion,
          affectedEmployeeCount: affectedEmployees.count,
          credentialConfigured: true,
        },
      }, eventId, tx);
      return { profile, event, affectedEmployeeCount: affectedEmployees.count };
    });
    this.audit.rememberEvent(result.event);
    return {
      ...this.toSummary(result.profile, true),
      warning: result.affectedEmployeeCount > 0
        ? `${result.affectedEmployeeCount} AI employee configuration(s) require re-evaluation because the provider execution configuration changed.`
        : null,
      affectedEmployeeCount: result.affectedEmployeeCount,
    };
  }

  async testProvider(id: string, actor: AuthUser): Promise<{ ok: true; message: string }> {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const profile = await this.prisma.aiProviderProfile.findFirst({ where: { id, tenantId } });
    if (!profile) throw new NotFoundException('AI provider profile not found');
    const row = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider: profile.integrationProvider } },
    });
    if (!row?.isActive) throw new BadRequestException('AI provider credential is not configured');

    let ok = true;
    let safeMessage: string | null = null;
    try {
      const credential = decryptCredentials<StoredAiCredential>(row.credentialsJson);
      await this.testCandidate({
        apiKey: credential.apiKey,
        baseUrl: profile.baseUrl,
        model: profile.defaultModel,
        networkPolicy: profile.networkPolicy as AiNetworkPolicy,
      });
    } catch (error) {
      ok = false;
      safeMessage = this.safeConnectionError(error);
    }

    const eventId = randomUUID();
    const testedAt = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.aiProviderProfile.update({
        where: { id: profile.id },
        data: { lastTestedAt: testedAt, lastTestOk: ok, lastTestError: safeMessage },
      });
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.provider_connection_tested',
        entityType: 'ai_provider_profile',
        entityId: profile.id,
        entityLabel: profile.displayName,
        detail: { providerCode: profile.code, ok, error: safeMessage },
      }, eventId, tx);
      return { event };
    });
    this.audit.rememberEvent(result.event);
    if (!ok) throw new BadRequestException(safeMessage ?? 'AI provider connectivity test failed');
    return { ok: true, message: `Connected to ${profile.displayName} with model ${profile.defaultModel}` };
  }

  async setRoute(
    taskClass: AiTaskClass,
    input: { providerProfileId: string; model: string },
    actor: AuthUser,
  ) {
    this.assertDatabase();
    if (!isAiTaskClass(taskClass)) throw new BadRequestException('Unsupported AI task class');
    if (!input || typeof input !== 'object' || typeof input.providerProfileId !== 'string') {
      throw new BadRequestException('Provider route is invalid');
    }
    const model = typeof input.model === 'string' ? input.model.trim() : '';
    if (!model || model.length > 160) throw new BadRequestException('Model is required');
    const tenantId = this.tenantContext.getTenantId();
    const provider = await this.prisma.aiProviderProfile.findFirst({
      where: { id: input.providerProfileId, tenantId, isActive: true },
    });
    if (!provider) throw new NotFoundException('Active AI provider profile not found');
    const previous = await this.prisma.aiProviderRoute.findUnique({
      where: { tenantId_taskClass: { tenantId, taskClass } },
    });
    const changed = !previous || previous.providerProfileId !== provider.id || previous.model !== model;
    const affected = changed
      ? await this.prisma.aiEmployee.findMany({
          where: { tenantId, providerTaskClass: taskClass, isActive: true },
          include: { template: true },
        })
      : [];
    const eventId = randomUUID();
    const result = await this.prisma.$transaction(async (tx) => {
      const route = await tx.aiProviderRoute.upsert({
        where: { tenantId_taskClass: { tenantId, taskClass } },
        create: { tenantId, taskClass, providerProfileId: provider.id, model, updatedById: actor.id },
        update: { providerProfileId: provider.id, model, updatedById: actor.id },
      });
      if (changed && affected.length > 0) {
        await tx.aiEmployee.updateMany({
          where: { tenantId, providerTaskClass: taskClass, isActive: true },
          data: { evaluationState: 'stale', configurationVersion: { increment: 1 } },
        });
      }
      const event = await this.audit.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'ai.provider_route_changed',
        entityType: 'ai_provider_route',
        entityId: route.id,
        entityLabel: taskClass,
        detail: {
          taskClass,
          providerCode: provider.code,
          model,
          changed,
          affectedEmployeeIds: affected.map((employee) => employee.id),
          affectedTasks: [...new Set(affected.flatMap((employee) =>
            Array.isArray(employee.allowedActionsJson)
              ? employee.allowedActionsJson.filter((item): item is string => typeof item === 'string')
              : [],
          ))],
          evaluationSuites: affected.map((employee) => employee.template.evaluationSuiteJson),
        },
      }, eventId, tx);
      return { route, event };
    });
    this.audit.rememberEvent(result.event);
    return {
      taskClass,
      providerProfileId: provider.id,
      providerCode: provider.code,
      providerDisplayName: provider.displayName,
      model,
      changed,
      warning: changed && affected.length > 0
        ? `${affected.length} AI employee configuration(s) require re-evaluation before policy-gated autonomous work.`
        : null,
      affectedEmployees: affected.map((employee) => ({
        id: employee.id,
        displayName: employee.displayName,
        affectedTasks: Array.isArray(employee.allowedActionsJson)
          ? employee.allowedActionsJson.filter((item): item is string => typeof item === 'string')
          : [],
        requiredEvaluation: employee.requiredEvaluation,
        evaluationSuite: employee.template.evaluationSuiteJson,
      })),
    };
  }

  async resolveProvider(taskClass: AiTaskClass): Promise<ResolvedAiProviderConfig> {
    this.assertDatabase();
    const tenantId = this.tenantContext.getTenantId();
    await this.ensureLegacyOpenAiProfile(tenantId);
    const route = await this.prisma.aiProviderRoute.findUnique({
      where: { tenantId_taskClass: { tenantId, taskClass } },
      include: { providerProfile: true },
    });
    const profile = route?.providerProfile
      ?? await this.prisma.aiProviderProfile.findFirst({ where: { tenantId, code: 'openai', isActive: true } })
      ?? await this.prisma.aiProviderProfile.findFirst({
        where: { tenantId, isActive: true },
        orderBy: [{ code: 'asc' }],
      });
    if (!profile?.isActive) throw new ForbiddenException('No active AI provider is configured');
    const row = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider: profile.integrationProvider } },
    });
    if (!row?.isActive) throw new ForbiddenException('AI provider credentials are not configured');
    let credential: StoredAiCredential;
    try {
      credential = decryptCredentials<StoredAiCredential>(row.credentialsJson);
    } catch {
      throw new ForbiddenException('AI provider credentials are corrupted');
    }
    if (!credential.apiKey?.trim()) throw new ForbiddenException('AI provider credentials are not configured');
    if (profile.baseUrl) {
      await this.endpointPolicy.assertAllowed(profile.baseUrl, profile.networkPolicy as AiNetworkPolicy);
    }
    return {
      providerProfileId: profile.id,
      providerCode: profile.code,
      providerKind: profile.kind as ResolvedAiProviderConfig['providerKind'],
      displayName: profile.displayName,
      apiKey: credential.apiKey,
      baseUrl: profile.baseUrl,
      model: route?.model || profile.defaultModel,
      taskClass,
      supportsTools: profile.supportsTools,
      credentialVersion: profile.credentialVersion,
      configurationVersion: profile.configurationVersion,
      inputCostPerMillionUsd: profile.inputCostPerMillionUsd == null ? null : Number(profile.inputCostPerMillionUsd),
      outputCostPerMillionUsd: profile.outputCostPerMillionUsd == null ? null : Number(profile.outputCostPerMillionUsd),
    };
  }

  estimateCost(config: ResolvedAiProviderConfig, inputTokens?: number, outputTokens?: number): number | null {
    if (config.inputCostPerMillionUsd == null && config.outputCostPerMillionUsd == null) return null;
    const inputCost = ((inputTokens ?? 0) / 1_000_000) * (config.inputCostPerMillionUsd ?? 0);
    const outputCost = ((outputTokens ?? 0) / 1_000_000) * (config.outputCostPerMillionUsd ?? 0);
    return Number((inputCost + outputCost).toFixed(6));
  }

  private async ensureLegacyOpenAiProfile(tenantId: string): Promise<void> {
    const existingProfile = await this.prisma.aiProviderProfile.findFirst({
      where: { tenantId, integrationProvider: 'openai' },
      select: { id: true },
    });
    if (existingProfile) return;
    const legacy = await this.prisma.integrationConfig.findUnique({
      where: { tenantId_provider: { tenantId, provider: 'openai' } },
    });
    if (!legacy) return;
    let model = 'gpt-4o-mini';
    try {
      model = decryptCredentials<StoredAiCredential>(legacy.credentialsJson).model || model;
    } catch {
      // Keep the profile redacted and let the normal credential error surface on use.
    }
    await this.prisma.aiProviderProfile.upsert({
      where: { tenantId_code: { tenantId, code: 'openai' } },
      create: {
        tenantId,
        code: 'openai',
        displayName: 'OpenAI',
        kind: 'openai',
        integrationProvider: 'openai',
        defaultModel: model,
        networkPolicy: 'public_only',
        supportsTools: true,
        isActive: legacy.isActive,
        lastTestedAt: legacy.lastTestedAt,
        lastTestOk: legacy.lastTestOk,
      },
      update: {},
    });
  }

  private validateProviderInput(raw: AiProviderUpsertInput) {
    if (!raw || typeof raw !== 'object') throw new BadRequestException('Provider configuration is required');
    if (raw.id !== undefined && typeof raw.id !== 'string') throw new BadRequestException('Provider id is invalid');
    if (raw.apiKey !== undefined && (typeof raw.apiKey !== 'string' || raw.apiKey.length > 20_000)) {
      throw new BadRequestException('Provider credential is invalid');
    }
    if (raw.baseUrl != null && typeof raw.baseUrl !== 'string') {
      throw new BadRequestException('Provider base URL is invalid');
    }
    if (raw.supportsTools !== undefined && typeof raw.supportsTools !== 'boolean') {
      throw new BadRequestException('Provider tool support flag is invalid');
    }
    if (raw.isActive !== undefined && typeof raw.isActive !== 'boolean') {
      throw new BadRequestException('Provider active flag is invalid');
    }
    const code = typeof raw.code === 'string' ? raw.code.trim().toLowerCase() : '';
    const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
    const defaultModel = typeof raw.defaultModel === 'string' ? raw.defaultModel.trim() : '';
    if (!code || !/^[a-z0-9][a-z0-9_-]{1,63}$/.test(code)) {
      throw new BadRequestException('Provider code must use 2-64 lowercase letters, numbers, dashes, or underscores');
    }
    if (!displayName || displayName.length > 120) throw new BadRequestException('Provider name is required');
    if (!isAiProviderKind(raw.kind)) throw new BadRequestException('Unsupported AI provider kind');
    if (!defaultModel || defaultModel.length > 160) throw new BadRequestException('Default model is required');
    const networkPolicy = raw.networkPolicy ?? 'public_only';
    if (!isAiNetworkPolicy(networkPolicy)) throw new BadRequestException('Unsupported AI endpoint network policy');
    const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() || null : null;
    if (raw.kind === 'openai_compatible' && !baseUrl) {
      throw new BadRequestException('An OpenAI-compatible provider requires a base URL');
    }
    for (const value of [raw.inputCostPerMillionUsd, raw.outputCostPerMillionUsd]) {
      if (value != null && (!Number.isFinite(value) || value < 0 || value > 1_000_000)) {
        throw new BadRequestException('Provider token cost must be a non-negative finite number');
      }
    }
    return {
      ...raw,
      code,
      displayName,
      defaultModel,
      baseUrl,
      networkPolicy,
      supportsTools: raw.supportsTools ?? true,
      inputCostPerMillionUsd: raw.inputCostPerMillionUsd ?? null,
      outputCostPerMillionUsd: raw.outputCostPerMillionUsd ?? null,
      isActive: raw.isActive ?? true,
    };
  }

  private async testCandidate(input: {
    apiKey: string;
    baseUrl: string | null;
    model: string;
    networkPolicy: AiNetworkPolicy;
  }): Promise<void> {
    if (input.baseUrl) await this.endpointPolicy.assertAllowed(input.baseUrl, input.networkPolicy);
    const client = new OpenAI({
      apiKey: input.apiKey,
      ...(input.baseUrl ? { baseURL: input.baseUrl } : {}),
      timeout: 15_000,
      maxRetries: 0,
      fetch: AI_NO_REDIRECT_FETCH,
    });
    try {
      await client.chat.completions.create({
        model: input.model,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        ...buildChatCompletionTuning(input.model, 64),
      });
    } catch (error) {
      throw new BadRequestException(this.safeConnectionError(error));
    }
  }

  private safeConnectionError(error: unknown): string {
    if (error instanceof BadRequestException) return error.message;
    if (error instanceof OpenAI.AuthenticationError) return 'AI provider rejected the credential';
    if (error instanceof OpenAI.NotFoundError) return 'AI provider or model was not found';
    if (error instanceof OpenAI.APIConnectionTimeoutError) return 'AI provider connection timed out';
    if (error instanceof OpenAI.APIConnectionError) return 'AI provider could not be reached';
    return 'AI provider connectivity test failed';
  }

  private toSummary(profile: {
    id: string;
    code: string;
    displayName: string;
    kind: string;
    baseUrl: string | null;
    defaultModel: string;
    networkPolicy: string;
    supportsTools: boolean;
    inputCostPerMillionUsd: unknown;
    outputCostPerMillionUsd: unknown;
    isActive: boolean;
    credentialVersion: number;
    configurationVersion: number;
    lastTestedAt: Date | null;
    lastTestOk: boolean | null;
    lastTestError: string | null;
  }, credentialConfigured: boolean): AiProviderSummary {
    return {
      id: profile.id,
      code: profile.code,
      displayName: profile.displayName,
      kind: profile.kind as AiProviderSummary['kind'],
      baseUrl: profile.baseUrl,
      defaultModel: profile.defaultModel,
      networkPolicy: profile.networkPolicy as AiProviderSummary['networkPolicy'],
      supportsTools: profile.supportsTools,
      inputCostPerMillionUsd: profile.inputCostPerMillionUsd == null ? null : Number(profile.inputCostPerMillionUsd),
      outputCostPerMillionUsd: profile.outputCostPerMillionUsd == null ? null : Number(profile.outputCostPerMillionUsd),
      isActive: profile.isActive,
      credentialConfigured,
      credentialVersion: profile.credentialVersion,
      configurationVersion: profile.configurationVersion,
      lastTestedAt: profile.lastTestedAt?.toISOString() ?? null,
      lastTestOk: profile.lastTestOk,
      lastTestError: profile.lastTestError,
    };
  }

  private assertDatabase(): void {
    if (!this.prisma.connectionEnabled) throw new BadRequestException('Database not available');
  }
}
