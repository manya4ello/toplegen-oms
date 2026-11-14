import { randomUUID } from 'node:crypto';
import { Reflector } from '@nestjs/core';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { InboxExtractionActionsController } from './inbox-extraction-actions.controller';

describe('internal extraction action wire contract', () => {
  const service = { prepare: jest.fn(), lookup: jest.fn(), confirm: jest.fn() };
  const controller = new InboxExtractionActionsController(service as never);
  const actor = { id: randomUUID(), tenantId: randomUUID() } as never;
  beforeEach(() => jest.clearAllMocks());

  it('requires inbox write only for explicit mutations', () => {
    const reflector = new Reflector();
    for (const handler of ['prepare', 'confirm'] as const)
      expect(reflector.get(REQUIRED_PERMISSIONS_KEY, InboxExtractionActionsController.prototype[handler]))
        .toEqual(['inbox.read', 'products.read', 'inbox.write']);
    expect(reflector.get(REQUIRED_PERMISSIONS_KEY, InboxExtractionActionsController.prototype.lookup))
      .toEqual(['inbox.read', 'products.read']);
  });
  it('normalizes operation identity and delegates a confirm without an editable plan', () => {
    const operationId = randomUUID(), actionId = randomUUID();
    controller.confirm('thread', 'message', actor, {
      operationId: operationId.toUpperCase(), actionId, preparedHash: 'a'.repeat(64), confirmed: true,
    });
    expect(service.confirm).toHaveBeenCalledWith('thread', 'message', actor, {
      operationId, actionId, preparedHash: 'a'.repeat(64), confirmed: true,
    });
  });
  it('rejects extra fields and ambiguous lookup selectors before delegation', () => {
    expect(() => controller.lookup('thread', 'message', actor, { actionId: randomUUID(), operationId: randomUUID() })).toThrow();
    expect(() => controller.confirm('thread', 'message', actor, {
      actionId: randomUUID(), operationId: randomUUID(), preparedHash: 'a'.repeat(64), confirmed: true, operatorInput: {},
    })).toThrow();
    expect(service.lookup).not.toHaveBeenCalled();
    expect(service.confirm).not.toHaveBeenCalled();
  });
});
