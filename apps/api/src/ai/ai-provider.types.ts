export const AI_TASK_CLASSES = [
  'assistant',
  'structured_extraction',
  'drafting',
  'autonomous_action',
] as const;

export type AiTaskClass = (typeof AI_TASK_CLASSES)[number];

export const AI_PROVIDER_KINDS = ['openai', 'openai_compatible'] as const;
export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number];

export const AI_NETWORK_POLICIES = ['public_only', 'allow_private'] as const;
export type AiNetworkPolicy = (typeof AI_NETWORK_POLICIES)[number];

export interface AiProviderUpsertInput {
  id?: string;
  code: string;
  displayName: string;
  kind: AiProviderKind;
  apiKey?: string;
  baseUrl?: string | null;
  defaultModel: string;
  networkPolicy?: AiNetworkPolicy;
  supportsTools?: boolean;
  inputCostPerMillionUsd?: number | null;
  outputCostPerMillionUsd?: number | null;
  isActive?: boolean;
}

export interface AiProviderSummary {
  id: string;
  code: string;
  displayName: string;
  kind: AiProviderKind;
  baseUrl: string | null;
  defaultModel: string;
  networkPolicy: AiNetworkPolicy;
  supportsTools: boolean;
  inputCostPerMillionUsd: number | null;
  outputCostPerMillionUsd: number | null;
  isActive: boolean;
  credentialConfigured: boolean;
  credentialVersion: number;
  configurationVersion: number;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  warning?: string | null;
  affectedEmployeeCount?: number;
}

export interface ResolvedAiProviderConfig {
  providerProfileId: string | null;
  providerCode: string;
  providerKind: AiProviderKind;
  displayName: string;
  apiKey: string;
  baseUrl: string | null;
  model: string;
  taskClass: AiTaskClass;
  supportsTools: boolean;
  credentialVersion: number;
  configurationVersion: number;
  inputCostPerMillionUsd: number | null;
  outputCostPerMillionUsd: number | null;
}

export interface AiProviderRouteSummary {
  id: string;
  taskClass: AiTaskClass;
  providerProfileId: string;
  providerCode: string;
  providerDisplayName: string;
  model: string;
  updatedAt: string;
}

export function isAiTaskClass(value: unknown): value is AiTaskClass {
  return typeof value === 'string' && (AI_TASK_CLASSES as readonly string[]).includes(value);
}

export function isAiProviderKind(value: unknown): value is AiProviderKind {
  return typeof value === 'string' && (AI_PROVIDER_KINDS as readonly string[]).includes(value);
}

export function isAiNetworkPolicy(value: unknown): value is AiNetworkPolicy {
  return typeof value === 'string' && (AI_NETWORK_POLICIES as readonly string[]).includes(value);
}
