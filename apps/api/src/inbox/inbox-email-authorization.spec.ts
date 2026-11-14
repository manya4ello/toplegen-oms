import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { AttachmentsService } from '../attachments/attachments.service';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  login: 'employee@example.com',
  displayName: 'Employee',
  roles: ['sales_manager'],
  permissions: [
    'inbox.read',
    'inbox.write',
    'communication.send',
    'email.send',
  ],
};

function grantDenied(capability: 'read' | 'send' | 'manage') {
  return new ForbiddenException({
    code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
    capability,
    message: `An active organization mailbox ${capability} grant is required`,
  });
}

describe('Inbox email route authorization', () => {
  it('denies a direct link route before mutating the thread relation', async () => {
    const requireThreadCapabilities = jest
      .fn()
      .mockRejectedValue(grantDenied('manage'));
    const linkEntity = jest.fn();
    const controller = new InboxController(
      {
        requireThreadCapabilities,
        getThreadWorkspace: jest.fn(),
      } as never,
      {} as never,
      { linkEntity } as never,
      {} as never,
      {} as never,
    );

    const error = await controller
      .linkEntity(
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        {
          entityType: 'rfq',
          entityId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          entityRef: 'RFQ-1',
        },
        actor,
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
    });
    expect(linkEntity).not.toHaveBeenCalled();
  });

  it('denies reply before the communication provider can be prepared or called', async () => {
    const providerSend = jest.fn();
    const service = Object.create(InboxService.prototype) as InboxService;
    Object.assign(service, {
      prismaService: { connectionEnabled: true },
      emailConnectorAccess: {
        requireThreadCapabilities: jest
          .fn()
          .mockRejectedValue(grantDenied('send')),
      },
      communicationService: { send: providerSend },
      getThreadRecord: jest.fn(),
    });

    const error = await service
      .sendReply(
        'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        { text: 'Reply' },
        actor,
        'reply-operation',
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
      capability: 'send',
    });
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('denies a direct inbound-email attachment read before storage access', async () => {
    const storageRead = jest.fn();
    const service = Object.create(
      AttachmentsService.prototype,
    ) as AttachmentsService;
    Object.assign(service, {
      prismaService: { connectionEnabled: false },
      attachments: [
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          entityType: 'sales_intake_message',
          entityId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          entityLabel: null,
          fileName: 'private.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
          category: 'correspondence',
          notes: null,
          uploadedBy: 'System',
          uploadedByUserId: actor.id,
          uploadedAt: '2026-07-18T00:00:00.000Z',
          storageKey: 'must-not-be-read',
        },
      ],
      emailConnectorAccess: {
        requireMessageCapability: jest
          .fn()
          .mockRejectedValue(grantDenied('read')),
      },
      resolveWithinUploads: storageRead,
    });

    const error = await service
      .getBinary('dddddddd-dddd-4ddd-8ddd-dddddddddddd', actor)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
      capability: 'read',
    });
    expect(storageRead).not.toHaveBeenCalled();
  });
});
