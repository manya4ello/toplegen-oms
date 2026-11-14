import { ApiActionsController } from './api-actions.controller';

describe('ApiActionsController MCP provenance', () => {
  const actor = { id: 'user-1' } as never;
  const body = {
    confirmed: true,
    lines: [{ requestedText: 'Widget', quantity: 1 }],
  } as never;

  it('derives MCP provenance from authenticated token metadata', async () => {
    const service = { confirmCreateRfq: jest.fn().mockResolvedValue({}) };
    const controller = new ApiActionsController(service as never);

    await controller.confirmCreateRfq(body, actor, 'submission-1', {
      authContext: { source: 'api_token', tokenName: 'mcp:codex' },
    } as never);
    await controller.confirmCreateRfq(body, actor, 'submission-2', {
      authContext: { source: 'session' },
    } as never);

    expect(service.confirmCreateRfq).toHaveBeenNthCalledWith(
      1,
      body,
      actor,
      'submission-1',
      'mcp',
    );
    expect(service.confirmCreateRfq).toHaveBeenNthCalledWith(
      2,
      body,
      actor,
      'submission-2',
      'offline',
    );
  });
});
