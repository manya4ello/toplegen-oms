import type { AuthUser } from '../auth/auth.types';
import { InboxService } from './inbox.service';

const threadId = '50000000-0000-4000-8000-000000000001';
const actor = {
  id: '60000000-0000-4000-8000-000000000001',
  tenantId: 'tenant-a',
  login: 'sales@example.test',
  displayName: 'Sales User',
} as unknown as AuthUser;

function threadRecord() {
  return {
    thread: {
      id: threadId,
      sourceType: 'email',
      subject: 'Operational thread',
      senderText: 'buyer@example.test',
      status: 'open',
      assignedUser: null,
      companyName: null,
      contactName: null,
      receivedAt: '2026-07-15T00:00:00.000Z',
      latestMessagePreview: 'Incoming message',
      externalThreadRef: 'buyer@example.test',
      riskLevel: 'normal',
      suggestedCompanyName: null,
      intakeType: null,
      linkedEntityType: null,
      linkedEntityId: null,
      linkedEntityRef: null,
    },
    requesterCompanyId: null,
    requesterContactId: null,
    linkedRfqId: null,
    messages: [],
    availableCompanies: [],
  };
}

function createHarness(options: { existing?: Record<string, unknown>; auditFailure?: Error } = {}) {
  const record = threadRecord();
  const createdAt = new Date('2026-07-15T10:00:00.000Z');
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    salesIntakeMessage: {
      findUnique: jest.fn().mockResolvedValue(options.existing ?? null),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({
        ...data,
        parsedJson: data.parsedJson,
        receivedAt: data.receivedAt ?? createdAt,
      })),
    },
  };
  const auditService = {
    recordEventDurably: options.auditFailure
      ? jest.fn().mockRejectedValue(options.auditFailure)
      : jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
    recordEvent: jest.fn(),
  };
  const prismaService = {
    connectionEnabled: true,
    $transaction: jest.fn().mockImplementation((callback) => callback(tx)),
    captureRecord: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    attachment: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const service = Object.create(InboxService.prototype) as InboxService;
  Object.assign(service, {
    prismaService,
    auditService,
    tenantContext: { getTenantId: () => 'tenant-a' },
  });
  jest
    .spyOn(service, 'requireThreadCapabilities')
    .mockResolvedValue(undefined);
  jest
    .spyOn(service, 'getThreadRecordInternal')
    .mockResolvedValue(record as never);
  jest.spyOn(service, 'getThreadWorkspace').mockImplementation(async () => record as never);
  return { service, record, tx, auditService };
}

describe('InboxService internal notes', () => {
  it('persists authorship and durable audit before exposing the note', async () => {
    const { service, record, tx, auditService } = createHarness();

    await service.sendReply(
      threadId,
      { kind: 'note', text: '  Check the customer limit.  ' },
      actor,
      'note-operation-0001',
    );

    expect(tx.salesIntakeMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        threadId,
        direction: 'note',
        bodyText: 'Check the customer limit.',
        channel: 'internal',
        senderUserId: actor.id,
        senderLogin: actor.login,
      }),
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(auditService.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'inbox.note_added' }),
      expect.any(String),
      tx,
    );
    expect(auditService.rememberEvent).toHaveBeenCalledWith({ id: 'audit-1' });
    expect(record.messages).toHaveLength(1);
    expect(record.messages[0]).toMatchObject({
      direction: 'note',
      senderLogin: actor.login,
    });
  });

  it('does not expose a ghost note when durable audit fails', async () => {
    const { service, record } = createHarness({ auditFailure: new Error('audit down') });

    await expect(
      service.sendReply(
        threadId,
        { kind: 'note', text: 'Do not ghost this note' },
        actor,
        'note-operation-0002',
      ),
    ).rejects.toThrow('audit down');
    expect(record.messages).toHaveLength(0);
  });

  it('replays the same idempotent note without another write', async () => {
    const bodyText = 'Already persisted';
    const first = createHarness();
    await first.service.sendReply(
      threadId,
      { kind: 'note', text: bodyText },
      actor,
      'note-operation-0003',
    );
    const created = first.tx.salesIntakeMessage.create.mock.results[0]!.value;
    const existing = await created;
    const replay = createHarness({ existing });

    await replay.service.sendReply(
      threadId,
      { kind: 'note', text: bodyText },
      actor,
      'note-operation-0003',
    );

    expect(replay.tx.salesIntakeMessage.create).not.toHaveBeenCalled();
    expect(replay.auditService.recordEventDurably).not.toHaveBeenCalled();
    expect(replay.record.messages).toHaveLength(1);
  });
});
