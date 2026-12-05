import { buildChatCompletionTuning } from './ai-chat-parameters';

describe('buildChatCompletionTuning', () => {
  it.each(['gpt-6-luna', 'openai/gpt-6-luna-2026-09-01'])('uses the Luna non-reasoning chat contract for %s', model => {
    expect(buildChatCompletionTuning(model, 100, 0)).toEqual({
      max_completion_tokens: 100, reasoning_effort: 'none',
    });
  });
  it('uses GPT-5 completion and reasoning controls without custom temperature', () => {
    expect(buildChatCompletionTuning('gpt-5-mini', 400, 0.2)).toEqual({
      max_completion_tokens: 400,
      reasoning_effort: 'minimal',
    });
    expect(buildChatCompletionTuning('openai/gpt-5-nano', 100, 0)).toEqual({
      max_completion_tokens: 100,
      reasoning_effort: 'minimal',
    });
  });

  it('keeps legacy-compatible controls for earlier and third-party models', () => {
    expect(buildChatCompletionTuning('gpt-4o-mini', 300, 0.4)).toEqual({
      max_tokens: 300,
      temperature: 0.4,
    });
    expect(buildChatCompletionTuning('qwen3:8b', 800)).toEqual({
      max_tokens: 800,
    });
  });
});
