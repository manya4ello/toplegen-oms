export interface AiModelOption {
  id: string;
  label: string;
}

export const OPENAI_MODEL_OPTIONS: readonly AiModelOption[] = [
  { id: 'gpt-5-nano', label: 'GPT-5 nano' },
  { id: 'gpt-5-mini', label: 'GPT-5 mini' },
  { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
];

interface AssignmentProvider {
  id: string;
  code: string;
  displayName: string;
  defaultModel: string;
  isActive: boolean;
}

interface AssignmentRoute {
  taskClass: string;
  providerProfileId: string;
  model: string;
}

export interface AiModelAssignment {
  providerProfileId: string;
  providerCode: string;
  providerDisplayName: string;
  model: string;
  explicitRoute: boolean;
  available: boolean;
}

export function modelOptionsWithCurrent(currentModel: string): readonly AiModelOption[] {
  const current = currentModel.trim();
  if (!current || OPENAI_MODEL_OPTIONS.some((option) => option.id === current)) {
    return OPENAI_MODEL_OPTIONS;
  }
  return [{ id: current, label: current }, ...OPENAI_MODEL_OPTIONS];
}

export function resolveAiModelAssignment(
  taskClass: string,
  providers: readonly AssignmentProvider[],
  routes: readonly AssignmentRoute[],
): AiModelAssignment | null {
  const route = routes.find((candidate) => candidate.taskClass === taskClass);
  if (route) {
    const provider = providers.find((candidate) => candidate.id === route.providerProfileId);
    if (!provider) return null;
    return {
      providerProfileId: provider.id,
      providerCode: provider.code,
      providerDisplayName: provider.displayName,
      model: route.model || provider.defaultModel,
      explicitRoute: true,
      available: provider.isActive,
    };
  }

  const activeProviders = providers.filter((provider) => provider.isActive);
  const provider = activeProviders.find((candidate) => candidate.code === 'openai')
    ?? [...activeProviders].sort((left, right) => left.code.localeCompare(right.code))[0];
  if (!provider) return null;

  return {
    providerProfileId: provider.id,
    providerCode: provider.code,
    providerDisplayName: provider.displayName,
    model: provider.defaultModel,
    explicitRoute: false,
    available: true,
  };
}
