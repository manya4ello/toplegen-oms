export function isGpt6Luna(model: string): boolean {
  return /(?:^|\/)gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/i.test(model.trim());
}

export function buildChatCompletionTuning(
  model: string,
  maxTokens: number,
  temperature?: number,
) {
  const normalizedModel = model.trim().toLowerCase().split('/').at(-1) ?? '';
  if (isGpt6Luna(normalizedModel)) {
    return { max_completion_tokens: maxTokens, reasoning_effort: 'none' as const };
  }
  if (/^gpt-(?:[6-9]|\d{2,})(?:[.-]|$)/.test(normalizedModel)) {
    return { max_completion_tokens: maxTokens };
  }
  if (normalizedModel.startsWith('gpt-5')) {
    return {
      max_completion_tokens: maxTokens,
      reasoning_effort: 'minimal' as const,
    };
  }

  return {
    max_tokens: maxTokens,
    ...(temperature == null ? {} : { temperature }),
  };
}
