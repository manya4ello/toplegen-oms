import type { AuthUser } from '../auth/auth.types';
import { InboxController } from './inbox.controller';

const actor = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-1',
  login: 'sales@example.com',
  displayName: 'Sales User',
  roles: ['sales_manager'],
  permissions: ['inbox.read', 'inbox.write'],
} as AuthUser;

describe('Inbox archive compatibility endpoint', () => {
  it('delegates to the canonical local-only outcome with the inspected version', async () => {
    const getThreadWorkspace = jest.fn(async () => ({
      thread: { version: '2026-08-15T00:00:00.000Z' },
    }));
    const setOutcome = jest.fn(async () => ({
      threadId: 'thread-1',
      outcome: 'no_action_required',
      threadStatus: 'archived',
      captureId: null,
      canceledTaskId: null,
      canceledHandoffIds: [],
      providerEffect: 'none',
      version: '2026-08-15T00:01:00.000Z',
    }));
    const controller = new InboxController(
      { getThreadWorkspace } as never,
      {} as never,
      {} as never,
      {} as never,
      { setOutcome } as never,
    );

    await expect(
      controller.archiveThread(
        'thread-1',
        { disposition: 'non_actionable', reason: 'Not business work' },
        actor,
        'archive-compatibility-key',
      ),
    ).resolves.toMatchObject({ providerEffect: 'none' });

    expect(setOutcome).toHaveBeenCalledWith(
      'thread-1',
      {
        outcome: 'no_action_required',
        expectedVersion: '2026-08-15T00:00:00.000Z',
        reason: 'Not business work',
      },
      actor,
      'archive-compatibility-key',
    );
  });
});
