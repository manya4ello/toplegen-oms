/**
 * GPT-5 Chat Completions rejects the legacy `max_tokens` parameter and custom
 * temperature values. Keep legacy parameters for older/OpenAI-compatible
 * models while using the supported GPT-5 controls for direct and routed names.
 */
export function buildChatCompletionTuning(
  model: string,
  maxTokens: number,
  temperature?: number,
) {
  const normalizedModel = model.trim().toLowerCase().split('/').at(-1) ?? '';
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
