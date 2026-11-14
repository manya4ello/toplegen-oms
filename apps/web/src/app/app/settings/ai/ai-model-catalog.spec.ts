import {
  OPENAI_MODEL_OPTIONS,
  modelOptionsWithCurrent,
  resolveAiModelAssignment,
} from './ai-model-catalog';

describe('AI model catalog', () => {
  it('keeps a previously configured model visible alongside curated OpenAI models', () => {
    expect(modelOptionsWithCurrent('gpt-custom')).toEqual([
      { id: 'gpt-custom', label: 'gpt-custom' },
      ...OPENAI_MODEL_OPTIONS,
    ]);
  });

  it('resolves the exact provider and model selected by a task route', () => {
    expect(resolveAiModelAssignment(
      'structured_extraction',
      [{
        id: 'provider-1',
        code: 'openai',
        displayName: 'OpenAI',
        defaultModel: 'gpt-4o-mini',
        isActive: true,
      }],
      [{
        taskClass: 'structured_extraction',
        providerProfileId: 'provider-1',
        model: 'gpt-5-nano',
      }],
    )).toEqual({
      providerProfileId: 'provider-1',
      providerCode: 'openai',
      providerDisplayName: 'OpenAI',
      model: 'gpt-5-nano',
      explicitRoute: true,
      available: true,
    });
  });

  it('mirrors the backend fallback to the active OpenAI default model', () => {
    expect(resolveAiModelAssignment(
      'assistant',
      [
        {
          id: 'compatible-1',
          code: 'local',
          displayName: 'Local',
          defaultModel: 'qwen3:8b',
          isActive: true,
        },
        {
          id: 'openai-1',
          code: 'openai',
          displayName: 'OpenAI',
          defaultModel: 'gpt-5-mini',
          isActive: true,
        },
      ],
      [],
    )?.model).toBe('gpt-5-mini');
  });
});
