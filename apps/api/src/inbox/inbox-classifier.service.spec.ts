import { InboxClassifierService } from './inbox-classifier.service';

describe('InboxClassifierService', () => {
  const createService = (content: string | null, error?: Error) => {
    const create = error
      ? jest.fn().mockRejectedValue(error)
      : jest.fn().mockResolvedValue({ choices: [{ message: { content } }] });
    const aiFactory = {
      getClientBundle: jest.fn().mockResolvedValue({
        config: { model: 'test-model' },
        client: { chat: { completions: { create } } },
      }),
    };
    return { service: new InboxClassifierService(aiFactory as never), create };
  };

  it('returns an explicit classified outcome for a valid provider response', async () => {
    const { service } = createService(
      JSON.stringify({ intakeType: 'rfq', suggestedCompanyName: 'Acme', urgency: 'high' }),
    );

    await expect(service.classify('Please quote this item', 'email')).resolves.toEqual({
      status: 'classified',
      intakeType: 'rfq',
      suggestedCompanyName: 'Acme',
      urgency: 'high',
      failureCause: null,
    });
  });

  it('does not silently classify an invalid provider response as other', async () => {
    const { service } = createService('{not-json');

    await expect(service.classify('Please quote this item', 'email')).resolves.toMatchObject({
      status: 'failed',
      failureCause: 'invalid_response',
      intakeType: null,
    });
  });

  it('reports provider failure instead of returning a default classification', async () => {
    const { service } = createService(null, new Error('provider unavailable'));

    await expect(service.classify('Please quote this item', 'email')).resolves.toMatchObject({
      status: 'failed',
      failureCause: 'provider_error',
      failureMessage: 'provider unavailable',
    });
  });

  it('reports empty input without calling the provider', async () => {
    const { service, create } = createService(null);

    await expect(service.classify('   ', 'telegram')).resolves.toMatchObject({
      status: 'failed',
      failureCause: 'empty_input',
    });
    expect(create).not.toHaveBeenCalled();
  });
});
