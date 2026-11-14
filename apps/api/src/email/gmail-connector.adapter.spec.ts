/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { gmail_v1 } from 'googleapis';
import { createHmac } from 'node:crypto';

const mockSetCredentials = jest.fn();
const mockGetProfile = jest.fn();
const mockMessagesList = jest.fn();
const mockHistoryList = jest.fn();
const mockMessagesGet = jest.fn();
const mockAttachmentsGet = jest.fn();
const mockGmail = {
  users: {
    getProfile: mockGetProfile,
    messages: {
      list: mockMessagesList,
      get: mockMessagesGet,
      attachments: { get: mockAttachmentsGet },
    },
    history: { list: mockHistoryList },
  },
};

jest.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: jest.fn(() => ({ setCredentials: mockSetCredentials })),
    },
    gmail: jest.fn(() => mockGmail),
  },
}));

import {
  GMAIL_MANIFEST_FIELDS,
  GMAIL_MAX_MESSAGE_SIZE_BYTES,
  GmailConnectorAdapter,
} from './gmail-connector.adapter';
import { EmailConnectorReauthRequiredError } from './email-connector-provider.interface';

interface MessageFixture {
  readonly metadata: gmail_v1.Schema$Message;
  readonly manifest: gmail_v1.Schema$Message;
  readonly full: gmail_v1.Schema$Message;
}

describe('GmailConnectorAdapter', () => {
  const fixtures = new Map<string, MessageFixture>();

  beforeEach(() => {
    jest.clearAllMocks();
    fixtures.clear();
    process.env.GOOGLE_CLIENT_ID = 'google-client';
    process.env.GOOGLE_CLIENT_SECRET = 'google-secret';
    process.env.APP_URL = 'https://northwind.toplegen.com';
    process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID = 'mail-key-current';
    process.env.EMAIL_CREDENTIAL_KEYS_JSON = JSON.stringify({
      'mail-key-current': Buffer.alloc(32, 7).toString('base64'),
    });
    mockGetProfile.mockResolvedValue({ data: { historyId: '100' } });
    mockMessagesList.mockResolvedValue({ data: { messages: [] } });
    mockHistoryList.mockResolvedValue({
      data: { historyId: '101', history: [] },
    });
    mockMessagesGet.mockImplementation(
      (request: { id: string; format: string; fields?: string }) => {
        const fixture = fixtures.get(request.id);
        if (!fixture) throw new Error(`Unknown fixture ${request.id}`);
        if (request.format === 'metadata') return { data: fixture.metadata };
        if (request.fields === GMAIL_MANIFEST_FIELDS) {
          return { data: fixture.manifest };
        }
        return { data: fixture.full };
      },
    );
    mockAttachmentsGet.mockResolvedValue({
      data: { data: Buffer.from('attachment').toString('base64url') },
    });
  });

  afterAll(() => {
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.APP_URL;
    delete process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID;
    delete process.env.EMAIL_CREDENTIAL_KEYS_JSON;
  });

  it('captures an anchor-backed initial Inbox snapshot with item-safe cursors', async () => {
    fixtures.set('m-1', fixture('m-1', 'first body'));
    fixtures.set('m-2', fixture('m-2', 'second body'));
    mockMessagesList.mockResolvedValue({
      data: { messages: [{ id: 'm-1' }, { id: 'm-2' }] },
    });
    const adapter = new GmailConnectorAdapter();

    const page = await adapter.pullPage(input(null, 10));

    expect(mockGetProfile).toHaveBeenCalledTimes(1);
    expect(mockMessagesList).toHaveBeenCalledWith({
      userId: 'me',
      labelIds: ['INBOX'],
      maxResults: 10,
    });
    expect(page.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-1',
      'm-2',
    ]);
    expect(page.items[0]!.message).toMatchObject({
      gmailMessageId: 'm-1',
      providerThreadId: 'thread-m-1',
      rfcMessageId: '<m-1@example.test>',
    });
    expect(page.items[0]!.message).not.toHaveProperty('sourceRunId');
    expect(page.items[0]!.checkpointCursor).not.toBe(
      page.items[1]!.checkpointCursor,
    );
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(page.hasMore).toBe(true);
    expect(mockSetCredentials).toHaveBeenCalledWith({
      refresh_token: 'refresh-token',
    });
  });

  it('paginates Gmail history and carries the provider next-page token', async () => {
    fixtures.set('m-1', fixture('m-1', 'one'));
    fixtures.set('m-2', fixture('m-2', 'two'));
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    mockHistoryList
      .mockResolvedValueOnce({
        data: {
          historyId: '120',
          nextPageToken: 'history-page-2',
          history: [history('110', 'm-1')],
        },
      })
      .mockResolvedValueOnce({
        data: { historyId: '121', history: [history('111', 'm-2')] },
      });

    const first = await adapter.pullPage(input(cursor, 10));
    const second = await adapter.pullPage(input(first.nextCursor, 10));

    expect(first.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-1',
    ]);
    expect(first.hasMore).toBe(true);
    expect(second.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-2',
    ]);
    expect(second.hasMore).toBe(false);
    expect(mockHistoryList.mock.calls[1]![0]).toMatchObject({
      startHistoryId: '100',
      pageToken: 'history-page-2',
    });
  });

  it('keeps a durable cursor valid when the Google OAuth client secret rotates', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);

    process.env.GOOGLE_CLIENT_SECRET = 'rotated-google-secret';

    await expect(adapter.pullPage(input(cursor, 10))).resolves.toMatchObject({
      nextCursor: expect.any(String),
    });
  });

  it('reads a cursor signed by a trusted previous custody key and writes the current key', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID = 'mail-key-next';
    process.env.EMAIL_CREDENTIAL_KEYS_JSON = JSON.stringify({
      'mail-key-current': Buffer.alloc(32, 7).toString('base64'),
      'mail-key-next': Buffer.alloc(32, 8).toString('base64'),
    });

    const page = await adapter.pullPage(input(cursor, 10));

    expect(page.nextCursor).toMatch(/^gmail\.v2\.mail-key-next\./);
  });

  it('upgrades a valid legacy provider-signed cursor to the stable keyring', async () => {
    const adapter = new GmailConnectorAdapter();
    const current = await historyStart(adapter);
    const payload = current.split('.')[3]!;
    const signature = createHmac(
      'sha256',
      process.env.GOOGLE_CLIENT_SECRET!,
    )
      .update('gmail-connector-cursor\0', 'utf8')
      .update(payload, 'utf8')
      .digest('base64url');

    const page = await adapter.pullPage(
      input(`gmail.v1.${payload}.${signature}`, 10),
    );

    expect(page.nextCursor).toMatch(/^gmail\.v2\.mail-key-current\./);
  });

  it('resumes inside a multi-message history record after the durable item', async () => {
    for (const id of ['m-1', 'm-2', 'm-3']) fixtures.set(id, fixture(id, id));
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    const response = {
      data: {
        historyId: '130',
        history: [history('125', 'm-1', 'm-2', 'm-3')],
      },
    };
    mockHistoryList.mockResolvedValue(response);

    const page = await adapter.pullPage(input(cursor, 10));
    const resumed = await adapter.pullPage(
      input(page.items[0]!.checkpointCursor, 10),
    );

    expect(resumed.items.map((item) => item.message.providerMessageId)).toEqual(
      ['m-2', 'm-3'],
    );
  });

  it('returns a same-page continuation when the logical page limit is reached', async () => {
    for (const id of ['m-1', 'm-2', 'm-3']) fixtures.set(id, fixture(id, id));
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    mockHistoryList.mockResolvedValue({
      data: {
        historyId: '140',
        history: [history('135', 'm-1', 'm-2', 'm-3')],
      },
    });

    const first = await adapter.pullPage(input(cursor, 2));
    const second = await adapter.pullPage(input(first.nextCursor, 2));

    expect(first.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-1',
      'm-2',
    ]);
    expect(first.hasMore).toBe(true);
    expect(second.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-3',
    ]);
  });

  it('deduplicates repeated provider IDs within one history page without skipping later IDs', async () => {
    fixtures.set('m-1', fixture('m-1', 'one'));
    fixtures.set('m-2', fixture('m-2', 'two'));
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    mockHistoryList.mockResolvedValue({
      data: {
        historyId: '150',
        history: [history('145', 'm-1', 'm-1'), history('146', 'm-2')],
      },
    });

    const page = await adapter.pullPage(input(cursor, 10));

    expect(page.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-1',
      'm-2',
    ]);
    expect(
      mockMessagesGet.mock.calls.filter(
        ([request]) => request.id === 'm-1' && request.format === 'metadata',
      ),
    ).toHaveLength(1);
  });

  it('rejects a tampered or connector-replayed opaque cursor before provider access', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    const tampered = `${cursor.slice(0, -1)}${cursor.endsWith('a') ? 'b' : 'a'}`;
    mockHistoryList.mockClear();

    await expect(adapter.pullPage(input(tampered, 10))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      adapter.pullPage({
        ...input(cursor, 10),
        connectorId: 'other-connector',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mockHistoryList).not.toHaveBeenCalled();
  });

  it('checks sizeEstimate before requesting the body-free MIME manifest', async () => {
    const oversized = fixture('m-large', 'not fetched');
    fixtures.set('m-large', {
      ...oversized,
      metadata: {
        ...oversized.metadata,
        sizeEstimate: GMAIL_MAX_MESSAGE_SIZE_BYTES + 1,
      },
    });
    mockMessagesList.mockResolvedValue({
      data: { messages: [{ id: 'm-large' }] },
    });
    const adapter = new GmailConnectorAdapter();

    await expect(adapter.pullPage(input(null, 10))).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(mockMessagesGet).toHaveBeenCalledTimes(1);
    expect(mockMessagesGet).toHaveBeenCalledWith(
      expect.objectContaining({ format: 'metadata' }),
    );
  });

  it('uses a manifest fields mask that cannot transfer MIME body data', async () => {
    fixtures.set('m-1', fixture('m-1', 'body'));
    mockMessagesList.mockResolvedValue({ data: { messages: [{ id: 'm-1' }] } });
    const adapter = new GmailConnectorAdapter();

    await adapter.pullPage(input(null, 10));

    const manifestRequest = mockMessagesGet.mock.calls.find(
      ([request]) => request.format === 'full' && request.fields,
    )?.[0];
    expect(manifestRequest).toMatchObject({
      id: 'm-1',
      format: 'full',
      fields: GMAIL_MANIFEST_FIELDS,
    });
    expect(GMAIL_MANIFEST_FIELDS).not.toContain('data');
  });

  it('keeps body and attachment bytes lazy behind provider-neutral loaders', async () => {
    fixtures.set('m-1', fixtureWithAttachment('m-1', 'lazy body'));
    mockMessagesList.mockResolvedValue({ data: { messages: [{ id: 'm-1' }] } });
    const adapter = new GmailConnectorAdapter();

    const page = await adapter.pullPage(input(null, 10));
    const message = page.items[0]!.message;
    expect(mockAttachmentsGet).not.toHaveBeenCalled();
    expect(
      mockMessagesGet.mock.calls.filter(
        ([request]) => request.format === 'full' && !request.fields,
      ),
    ).toHaveLength(0);

    const chunks: Uint8Array[] = [];
    for await (const chunk of message.body.read({ maxBytes: 1024 })) {
      chunks.push(chunk);
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('lazy body');
    expect(
      mockMessagesGet.mock.calls.filter(
        ([request]) => request.format === 'full' && !request.fields,
      ),
    ).toHaveLength(1);

    const descriptor = message.attachments![0]!;
    await expect(message.attachmentLoader!(descriptor)).resolves.toEqual({
      encoding: 'base64url',
      data: Buffer.from('attachment').toString('base64url'),
    });
    expect(mockAttachmentsGet).toHaveBeenCalledWith({
      userId: 'me',
      messageId: 'm-1',
      id: 'attachment-m-1',
    });
  });

  it('fails visibly on expired history while preserving rate-limit and outage errors', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    mockHistoryList.mockRejectedValueOnce({ response: { status: 404 } });
    await expect(adapter.pullPage(input(cursor, 10))).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_GMAIL_HISTORY_CURSOR_INVALID',
      }),
    });

    const rateLimit = Object.assign(new Error('rate limited'), { code: 429 });
    mockHistoryList.mockClear();
    mockHistoryList.mockRejectedValue(rateLimit);
    await expect(adapter.pullPage(input(cursor, 10))).rejects.toBe(rateLimit);
    expect(mockHistoryList).toHaveBeenCalledTimes(3);
  });

  it('records the exact safe Gmail read stage and requires reauthorization for invalid grants', async () => {
    const adapter = new GmailConnectorAdapter();
    mockGetProfile.mockRejectedValueOnce({ response: { status: 403 } });
    await expect(adapter.pullPage(input(null, 10))).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_GMAIL_PROFILE_READ_FAILED',
      }),
    });

    mockGetProfile.mockRejectedValueOnce({
      response: { status: 400, data: { error: 'invalid_grant' } },
    });
    await expect(adapter.pullPage(input(null, 10))).rejects.toBeInstanceOf(
      EmailConnectorReauthRequiredError,
    );
  });

  it('does not silently skip malformed history entries or a poisoned message', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    mockHistoryList.mockResolvedValueOnce({
      data: {
        historyId: '160',
        history: [{ id: '155', messagesAdded: [{ message: {} }] }],
      },
    });
    await expect(adapter.pullPage(input(cursor, 10))).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_GMAIL_HISTORY_READ_FAILED',
      }),
    });

    fixtures.set('m-good', fixture('m-good', 'good'));
    fixtures.set('m-bad', fixture('m-bad', 'bad'));
    fixtures.set('m-later', fixture('m-later', 'later'));
    mockHistoryList.mockResolvedValueOnce({
      data: {
        historyId: '161',
        history: [history('156', 'm-good', 'm-bad', 'm-later')],
      },
    });
    // Let m-good complete through the default mock, then poison m-bad's metadata.
    mockMessagesGet.mockImplementation(
      (request: { id: string; format: string; fields?: string }) => {
        if (request.id === 'm-bad' && request.format === 'metadata') {
          throw new Error('poisoned message');
        }
        const value = fixtures.get(request.id)!;
        if (request.format === 'metadata') return { data: value.metadata };
        if (request.fields === GMAIL_MANIFEST_FIELDS)
          return { data: value.manifest };
        return { data: value.full };
      },
    );

    await expect(adapter.pullPage(input(cursor, 10))).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_GMAIL_METADATA_READ_FAILED',
      }),
    });
    expect(
      mockMessagesGet.mock.calls.some(([request]) => request.id === 'm-later'),
    ).toBe(false);
  });

  it('anchors a fresh live connection without listing historical Inbox mail', async () => {
    const adapter = new GmailConnectorAdapter();

    const page = await adapter.pullPage({
      ...input(null, 10),
      mode: 'live',
    });

    expect(mockGetProfile).toHaveBeenCalledTimes(1);
    expect(mockMessagesList).not.toHaveBeenCalled();
    expect(mockHistoryList).toHaveBeenCalledWith(
      expect.objectContaining({ startHistoryId: '100' }),
    );
    expect(page.items).toEqual([]);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  it('skips a Gmail history message that disappeared and continues from the durable cursor', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    fixtures.set('m-later', fixture('m-later', 'later'));
    mockHistoryList.mockResolvedValueOnce({
      data: {
        historyId: '162',
        history: [history('157', 'm-deleted', 'm-later')],
      },
    });
    mockMessagesGet.mockImplementation(
      (request: { id: string; format: string; fields?: string }) => {
        if (request.id === 'm-deleted') {
          throw { response: { status: 404 } };
        }
        const value = fixtures.get(request.id)!;
        if (request.format === 'metadata') return { data: value.metadata };
        if (request.fields === GMAIL_MANIFEST_FIELDS)
          return { data: value.manifest };
        return { data: value.full };
      },
    );

    const page = await adapter.pullPage(input(cursor, 10));

    expect(page.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-later',
    ]);
    expect(
      mockMessagesGet.mock.calls.filter(
        ([request]) => request.id === 'm-deleted',
      ),
    ).toHaveLength(1);
    expect(page.nextCursor).toEqual(expect.any(String));
    expect(page.hasMore).toBe(false);
  });

  it('skips a Gmail message deleted between metadata and manifest reads', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    fixtures.set('m-deleted', fixture('m-deleted', 'deleted'));
    fixtures.set('m-later', fixture('m-later', 'later'));
    mockHistoryList.mockResolvedValueOnce({
      data: {
        historyId: '163',
        history: [history('158', 'm-deleted', 'm-later')],
      },
    });
    mockMessagesGet.mockImplementation(
      (request: { id: string; format: string; fields?: string }) => {
        if (
          request.id === 'm-deleted' &&
          request.fields === GMAIL_MANIFEST_FIELDS
        ) {
          throw { response: { status: 404 } };
        }
        const value = fixtures.get(request.id)!;
        if (request.format === 'metadata') return { data: value.metadata };
        if (request.fields === GMAIL_MANIFEST_FIELDS)
          return { data: value.manifest };
        return { data: value.full };
      },
    );

    const page = await adapter.pullPage(input(cursor, 10));

    expect(page.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-later',
    ]);
    expect(
      mockMessagesGet.mock.calls.filter(
        ([request]) => request.id === 'm-deleted',
      ),
    ).toHaveLength(2);
  });

  it('skips a history message moved out of Inbox before metadata capture', async () => {
    const adapter = new GmailConnectorAdapter();
    const cursor = await historyStart(adapter);
    const moved = fixture('m-moved', 'moved');
    fixtures.set('m-moved', {
      ...moved,
      metadata: {
        ...moved.metadata,
        labelIds: ['UNREAD', 'TRASH'],
        payload: {
          headers: [
            { name: 'To', value: 'receiver@example.test' },
            { name: 'Subject', value: 'Moved before capture' },
          ],
        },
      },
    });
    fixtures.set('m-later', fixture('m-later', 'later'));
    mockHistoryList.mockResolvedValueOnce({
      data: {
        historyId: '164',
        history: [history('159', 'm-moved', 'm-later')],
      },
    });

    const page = await adapter.pullPage(input(cursor, 10));

    expect(page.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-later',
    ]);
    expect(
      mockMessagesGet.mock.calls.filter(
        ([request]) => request.id === 'm-moved',
      ),
    ).toHaveLength(1);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  function input(cursor: string | null, limit: number) {
    return {
      connectorId: 'connector-1',
      folderKey: 'INBOX',
      mode: 'history' as const,
      cursor,
      credential: { token: 'refresh-token' },
      limit,
    };
  }

  async function historyStart(adapter: GmailConnectorAdapter): Promise<string> {
    mockMessagesList.mockResolvedValueOnce({ data: { messages: [] } });
    const snapshot = await adapter.pullPage(input(null, 10));
    if (!snapshot.nextCursor)
      throw new Error('History cursor was not produced');
    return snapshot.nextCursor;
  }
});

function history(id: string, ...messageIds: string[]): gmail_v1.Schema$History {
  return {
    id,
    messagesAdded: messageIds.map((messageId) => ({
      message: { id: messageId, labelIds: ['INBOX'] },
    })),
  };
}

function fixture(id: string, bodyText: string): MessageFixture {
  const headers: gmail_v1.Schema$MessagePartHeader[] = [
    { name: 'From', value: `Sender ${id} <${id}@example.test>` },
    { name: 'Subject', value: `Subject ${id}` },
    { name: 'Date', value: 'Fri, 18 Jul 2026 10:00:00 +0300' },
    { name: 'Message-ID', value: `<${id}@example.test>` },
  ];
  const encodedBody = Buffer.from(bodyText).toString('base64url');
  return {
    metadata: {
      id,
      threadId: `thread-${id}`,
      labelIds: ['INBOX'],
      sizeEstimate: 1024,
      internalDate: '1784365200000',
      payload: { headers },
    },
    manifest: {
      id,
      payload: {
        partId: '0',
        mimeType: 'text/plain',
        body: { size: Buffer.byteLength(bodyText) },
      },
    },
    full: {
      id,
      payload: {
        partId: '0',
        mimeType: 'text/plain',
        body: { size: Buffer.byteLength(bodyText), data: encodedBody },
      },
    },
  };
}

function fixtureWithAttachment(id: string, bodyText: string): MessageFixture {
  const base = fixture(id, bodyText);
  const manifestParts: gmail_v1.Schema$MessagePart[] = [
    {
      partId: '0',
      mimeType: 'text/plain',
      body: { size: Buffer.byteLength(bodyText) },
    },
    {
      partId: '1',
      mimeType: 'application/pdf',
      filename: 'offer.pdf',
      headers: [{ name: 'Content-Disposition', value: 'attachment' }],
      body: { size: 10, attachmentId: `attachment-${id}` },
    },
  ];
  return {
    ...base,
    manifest: {
      id,
      payload: {
        partId: 'root',
        mimeType: 'multipart/mixed',
        body: { size: 0 },
        parts: manifestParts,
      },
    },
    full: {
      id,
      payload: {
        partId: 'root',
        mimeType: 'multipart/mixed',
        body: { size: 0 },
        parts: [
          {
            ...manifestParts[0],
            body: {
              size: Buffer.byteLength(bodyText),
              data: Buffer.from(bodyText).toString('base64url'),
            },
          },
          manifestParts[1]!,
        ],
      },
    },
  };
}
