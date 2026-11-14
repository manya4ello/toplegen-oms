import { InboxService } from './inbox.service';
import type { InboxThreadWorkspace } from './inbox.types';

describe('InboxService workspace attachments', () => {
  it('enriches messages with ready attachment metadata only', async () => {
    const attachmentFindMany = jest.fn().mockResolvedValue([
      {
        id: 'attachment-1',
        entityId: 'message-1',
        fileName: 'purchase-order.pdf',
        fileSize: 2048,
        mimeType: 'application/pdf',
      },
    ]);
    const service = new InboxService(
      {} as never,
      {
        connectionEnabled: true,
        attachment: { findMany: attachmentFindMany },
      } as never,
      {} as never,
      { getTenantId: () => 'tenant-1' } as never,
      {} as never,
    );
    const messages: InboxThreadWorkspace['messages'] = [
      {
        id: 'message-1',
        direction: 'incoming',
        senderText: 'Customer',
        bodyText: 'PO attached',
        receivedAt: '2026-08-03T06:00:00.000Z',
      },
      {
        id: 'message-2',
        direction: 'incoming',
        senderText: 'Customer',
        bodyText: 'No attachment',
        receivedAt: '2026-08-03T06:01:00.000Z',
      },
    ];

    const enriched = await (
      service as unknown as {
        withReadyAttachments: (
          value: InboxThreadWorkspace['messages'],
        ) => Promise<InboxThreadWorkspace['messages']>;
      }
    ).withReadyAttachments(messages);

    expect(attachmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 'tenant-1',
          entityType: 'sales_intake_message',
          entityId: { in: ['message-1', 'message-2'] },
          uploadState: 'ready',
        }),
      }),
    );
    expect(enriched[0]?.attachments).toEqual([
      {
        id: 'attachment-1',
        fileName: 'purchase-order.pdf',
        fileSize: 2048,
        mimeType: 'application/pdf',
      },
    ]);
    expect(enriched[1]?.attachments).toEqual([]);
  });
});
