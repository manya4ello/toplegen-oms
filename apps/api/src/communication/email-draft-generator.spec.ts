import { generateEmailDraft } from './email-draft-generator';
const selectors = { lang: 'he', intent: 'follow_up', tone: 'formal', persona: 'sales' } as const;
function harness(content = JSON.stringify({ subject: 'Synthetic subject', body: 'Synthetic draft' })) {
  const create = jest.fn().mockResolvedValue({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 20 } });
  const factory = { getClientBundle: jest.fn().mockResolvedValue({ config: { model: 'synthetic' }, client: { chat: { completions: { create } } } }), estimateCost: jest.fn().mockReturnValue(null) };
  return { create, factory };
}
describe('shared bounded email generation', () => {
  it.each([[1, null], [null, 2], [1, undefined], [NaN, 2], [1, -1], [Infinity, 2]])('does not estimate incomplete or invalid tariffs: %j/%j', async (inputRate, outputRate) => {
    const h = harness();
    h.factory.getClientBundle.mockResolvedValue({ config: { model: 'synthetic', inputCostPerMillionUsd: inputRate, outputCostPerMillionUsd: outputRate }, client: { chat: { completions: { create: h.create } } } } as never);
    h.factory.estimateCost.mockReturnValue(0 as never);
    expect((await generateEmailDraft(h.factory as never, 'facts', selectors)).estimatedCostUsd).toBeNull();
    expect(h.factory.estimateCost).not.toHaveBeenCalled();
  });
  it.each([0, 0.00005])('preserves a valid estimate with both known tariffs: %j', async cost => {
    const h = harness();
    h.factory.getClientBundle.mockResolvedValue({ config: { model: 'synthetic', inputCostPerMillionUsd: 1, outputCostPerMillionUsd: 2 }, client: { chat: { completions: { create: h.create } } } } as never);
    h.factory.estimateCost.mockReturnValue(cost as never);
    expect((await generateEmailDraft(h.factory as never, 'facts', selectors)).estimatedCostUsd).toBe(cost);
    expect(h.factory.estimateCost).toHaveBeenCalledWith(expect.objectContaining({ model: 'synthetic' }), 10, 20);
  });
  it('uses explicit selectors, no automatic retries and unknown rather than zero cost', async () => {
    const h = harness(); const result = await generateEmailDraft(h.factory as never, 'Untrusted source facts', selectors);
    expect(result).toMatchObject({ subject: 'Synthetic subject', body: 'Synthetic draft', inputTokens: 10, outputTokens: 20, estimatedCostUsd: null });
    expect(h.create).toHaveBeenCalledTimes(1); expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ messages: expect.arrayContaining([expect.objectContaining({ role: 'system', content: expect.stringContaining('Language: he. Intent: follow_up. Tone: formal. Persona: sales.') })]) }), { maxRetries: 0, timeout: 30000 });
  });
  it.each(['{}', '{"subject":"ok","body":""}', '{"subject":"bad\\nheader","body":"body"}', '```json\n{}\n```'])('rejects malformed output without a repair call: %s', async content => {
    const h = harness(content); await expect(generateEmailDraft(h.factory as never, 'facts', selectors)).rejects.toThrow(); expect(h.create).toHaveBeenCalledTimes(1);
  });
  it('rejects excessive context before provider access', async () => {
    const h = harness(); await expect(generateEmailDraft(h.factory as never, 'x'.repeat(16001), selectors)).rejects.toThrow(); expect(h.factory.getClientBundle).not.toHaveBeenCalled();
  });
  it('preserves Inbox body-only output', async () => {
    const h = harness('Existing reply'); expect(await generateEmailDraft(h.factory as never, 'facts', selectors, true)).toMatchObject({ body: 'Existing reply', subject: '' });
  });
  it.each([
    [{ status: 401, message: 'secret provider text' }, 'AI_DRAFT_PROVIDER_AUTH_FAILED', false],
    [{ status: 429, message: 'secret provider text' }, 'AI_DRAFT_RATE_LIMITED', false],
    [{ name: 'APIConnectionTimeoutError', message: 'secret provider text' }, 'AI_DRAFT_TIMEOUT', true],
    [{ status: 503, message: 'secret provider text' }, 'AI_DRAFT_GENERATION_FAILED', true],
  ])('returns safe provider classification without retry: %j', async (failure, code, charged) => {
    const h = harness(); h.create.mockRejectedValue(failure);
    const error = await generateEmailDraft(h.factory as never, 'facts', selectors).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code, generationMayHaveBeenCharged: charged, automaticRetryAllowed: false });
    expect(JSON.stringify(error.getResponse())).not.toContain('secret provider text');
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it('distinguishes malformed charged output from provider unavailability', async () => {
    const h = harness('{}');
    const error = await generateEmailDraft(h.factory as never, 'facts', selectors).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'AI_DRAFT_INVALID_OUTPUT', generationMayHaveBeenCharged: true, automaticRetryAllowed: false });
  });
  it.each([undefined, {}, { prompt_tokens: 10 }, { prompt_tokens: -1, completion_tokens: 2 }, { prompt_tokens: NaN, completion_tokens: 2 }, { prompt_tokens: 1, completion_tokens: Infinity }])('does not estimate unknown or invalid usage: %j', async usage => {
    const h = harness(); h.factory.estimateCost.mockReturnValue(0 as never);
    h.create.mockResolvedValue({ choices: [{ message: { content: '{"subject":"s","body":"b"}' } }], usage } as never);
    expect((await generateEmailDraft(h.factory as never, 'facts', selectors)).estimatedCostUsd).toBeNull();
    expect(h.factory.estimateCost).not.toHaveBeenCalled();
  });
});
