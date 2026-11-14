/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/require-await */
import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { InboundEmailContentSafetyService } from '../inbox/inbound-email-content-safety.service';
import { EmailConnectorReauthRequiredError } from './email-connector-provider.interface';
import { MicrosoftGraphConnectorAdapter } from './microsoft-graph-connector.adapter';

describe('MicrosoftGraphConnectorAdapter', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn<
    Promise<Response>,
    [RequestInfo | URL, RequestInit?]
  >();

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MICROSOFT_CLIENT_ID = 'microsoft-client';
    process.env.MICROSOFT_CLIENT_SECRET = 'microsoft-secret';
    process.env.MICROSOFT_TENANT_ID = '11111111-1111-4111-8111-111111111111';
    process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID = 'mail-key-current';
    process.env.EMAIL_CREDENTIAL_KEYS_JSON = JSON.stringify({
      'mail-key-current': Buffer.alloc(32, 9).toString('base64'),
    });
    global.fetch = fetchMock as typeof fetch;
    fetchMock.mockImplementation(defaultFetch);
  });

  afterAll(() => {
    global.fetch = originalFetch;
    delete process.env.MICROSOFT_CLIENT_ID;
    delete process.env.MICROSOFT_CLIENT_SECRET;
    delete process.env.MICROSOFT_TENANT_ID;
    delete process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID;
    delete process.env.EMAIL_CREDENTIAL_KEYS_JSON;
  });

  it.each([
    ['personal', 'personal-mailbox-object'],
    ['shared', 'shared-mailbox-object'],
  ] as const)(
    'targets the exact %s mailbox resource and exposes Microsoft provider identity',
    async (targetMailboxKind, targetMailboxId) => {
      const adapter = new MicrosoftGraphConnectorAdapter();

      const page = await adapter.pullPage(
        input(null, { targetMailboxKind, targetMailboxId }),
      );

      expect(adapter.provider).toBe('MICROSOFT');
      expect(adapter.credentialType).toBe('oauth_token');
      expect(adapter.credentialPurpose).toBe('refresh_token');
      expect(fetchMock.mock.calls.some(([url]) => isTokenCall(url))).toBe(
        false,
      );
      expect(page.items).toHaveLength(1);
      expect(page.items[0]!.message).not.toHaveProperty('sourceRunId');
      const deltaCall = graphCalls().find(([url]) =>
        requestUrl(url).includes('/messages/delta'),
      );
      expect(requestUrl(deltaCall![0])).toContain(
        `/users/${targetMailboxId}/mailFolders/inbox/messages/delta`,
      );
      expect(deltaCall?.[1]?.headers).toMatchObject({
        Authorization: 'Bearer access-token',
        Prefer: expect.stringContaining('IdType="ImmutableId"'),
      });
    },
  );

  it('prepares one connector-scoped access credential and exposes refresh rotation for coordinator CAS', async () => {
    const adapter = new MicrosoftGraphConnectorAdapter();

    await expect(
      adapter.prepareCredential({
        connectorId: 'connector-1',
        providerTenantId: process.env.MICROSOFT_TENANT_ID!,
        providerMailboxId: 'shared-mailbox-object',
        ownership: 'ORGANIZATION',
        credential: { token: 'refresh-token' },
      }),
    ).resolves.toEqual({
      credential: {
        token: 'access-token',
        targetMailboxId: 'shared-mailbox-object',
        targetMailboxKind: 'shared',
      },
      replacementCredential: {
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        value: { token: 'replacement-refresh-token' },
        expiresAt: null,
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST');
  });

  it('uses an item-safe opaque cursor across pending messages and Graph delta pagination', async () => {
    let deltaPage = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        deltaPage += 1;
        if (parsed.searchParams.has('$skiptoken')) {
          return jsonResponse({
            value: [{ id: 'm-3' }],
            '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=delta-2`,
          });
        }
        return jsonResponse({
          value: [{ id: 'm-1' }, { id: 'm-2' }],
          '@odata.nextLink': `${deltaBase('mailbox-object')}?$skiptoken=page-2`,
        });
      }
      return defaultGraphFetch(parsed, init);
    });
    const adapter = new MicrosoftGraphConnectorAdapter();

    const first = await adapter.pullPage(input(null));
    const second = await adapter.pullPage(input(first.nextCursor));
    const third = await adapter.pullPage(input(second.nextCursor));

    expect(first.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-1',
    ]);
    expect(second.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-2',
    ]);
    expect(third.items.map((item) => item.message.providerMessageId)).toEqual([
      'm-3',
    ]);
    expect(first.items[0]!.checkpointCursor).toBe(first.nextCursor);
    expect(second.items[0]!.checkpointCursor).toBe(second.nextCursor);
    expect(first.nextCursor).not.toContain('m-2');
    expect(first.nextCursor).not.toContain('page-2');
    expect(deltaPage).toBe(2);
    expect(third.hasMore).toBe(false);
  });

  it('keeps a durable cursor valid when the Microsoft OAuth client secret rotates', async () => {
    const adapter = new MicrosoftGraphConnectorAdapter();
    const first = await adapter.pullPage(input(null));

    process.env.MICROSOFT_CLIENT_SECRET = 'rotated-microsoft-secret';

    await expect(
      adapter.pullPage(input(first.nextCursor)),
    ).resolves.toBeDefined();
  });

  it('upgrades a valid legacy provider-signed cursor to the stable keyring', async () => {
    const adapter = new MicrosoftGraphConnectorAdapter();
    const first = await adapter.pullPage(input(null));
    const payload = JSON.parse(
      Buffer.from(first.nextCursor!.split('.')[3]!, 'base64url').toString(
        'utf8',
      ),
    ) as Record<string, unknown>;
    payload.mailboxBinding = createHmac(
      'sha256',
      process.env.MICROSOFT_CLIENT_SECRET!,
    )
      .update('microsoft-graph-target-mailbox\0', 'utf8')
      .update('mailbox-object', 'utf8')
      .digest('base64url');
    const legacyPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const signature = createHmac(
      'sha256',
      process.env.MICROSOFT_CLIENT_SECRET!,
    )
      .update('microsoft-graph-connector-cursor\0', 'utf8')
      .update(legacyPayload, 'utf8')
      .digest('base64url');

    const page = await adapter.pullPage(
      input(`microsoft-graph.v1.${legacyPayload}.${signature}`),
    );

    expect(page.nextCursor).toMatch(
      /^microsoft-graph\.v2\.mail-key-current\./,
    );
  });

  it('resumes after the durable item without fetching a later poisoned message early', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-good' }, { id: 'm-poison' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (parsed.pathname.endsWith('/messages/m-poison')) {
        return jsonResponse(
          { error: { code: 'ErrorInvalidIdMalformed' } },
          400,
        );
      }
      return defaultGraphFetch(parsed, init);
    });
    const adapter = new MicrosoftGraphConnectorAdapter();

    const first = await adapter.pullPage(input(null));

    expect(first.items[0]!.message.providerMessageId).toBe('m-good');
    expect(
      graphCalls().some(([url]) => requestUrl(url).includes('/m-poison')),
    ).toBe(false);
    await expect(adapter.pullPage(input(first.nextCursor))).rejects.toThrow(
      'Microsoft Graph request failed',
    );
  });

  it.each(['metadata', 'attachments'] as const)(
    'turns a message whose %s disappears into a durable tombstone and continues',
    async (missingResource) => {
      fetchMock.mockImplementation(async (url, init) => {
        if (isTokenCall(url)) return tokenResponse();
        const parsed = new URL(requestUrl(url));
        if (parsed.pathname.endsWith('/messages/delta')) {
          return jsonResponse({
            value: [{ id: 'm-gone' }, { id: 'm-next' }],
            '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
          });
        }
        const isGoneMetadata =
          missingResource === 'metadata' &&
          parsed.pathname.endsWith('/messages/m-gone') &&
          parsed.searchParams.get('$select') !== 'id,body';
        const isGoneAttachments =
          missingResource === 'attachments' &&
          parsed.pathname.endsWith('/messages/m-gone/attachments');
        if (isGoneMetadata || isGoneAttachments) {
          return jsonResponse({ error: { code: 'ErrorItemNotFound' } }, 404);
        }
        return defaultGraphFetch(parsed, init);
      });
      const adapter = new MicrosoftGraphConnectorAdapter();

      const first = await adapter.pullPage(input(null));
      await expect(
        new InboundEmailContentSafetyService().inspect(first.items[0]!.message),
      ).resolves.toMatchObject({
        status: 'quarantined',
        code: 'EMAIL_MICROSOFT_MESSAGE_GONE',
        providerMessageId: 'm-gone',
      });

      const second = await adapter.pullPage(input(first.nextCursor));
      expect(second.items[0]!.message.providerMessageId).toBe('m-next');
    },
  );

  it('rejects tampered, connector-replayed, or mailbox-replayed cursors before Graph access', async () => {
    const adapter = new MicrosoftGraphConnectorAdapter();
    const first = await adapter.pullPage(input(null));
    const cursor = first.nextCursor!;
    const tampered = `${cursor.slice(0, -1)}${cursor.endsWith('a') ? 'b' : 'a'}`;
    fetchMock.mockClear();

    await expect(adapter.pullPage(input(tampered))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      adapter.pullPage({ ...input(cursor), connectorId: 'other-connector' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      adapter.pullPage(
        input(cursor, { targetMailboxId: 'other-mailbox-object' }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces an expired delta token with explicit safe reset semantics', async () => {
    const adapter = new MicrosoftGraphConnectorAdapter();
    const first = await adapter.pullPage(input(null));
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse(
          { error: { code: 'syncStateNotFound', message: 'expired' } },
          410,
        );
      }
      return defaultGraphFetch(parsed, init);
    });

    await expect(
      adapter.pullPage(input(first.nextCursor)),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_MICROSOFT_DELTA_CURSOR_INVALID',
        restartRequired: true,
        resetCursor: null,
      }),
    });
  });

  it('honors Retry-After for bounded idempotent GET retries', async () => {
    const timeout = jest.spyOn(global, 'setTimeout').mockImplementation(((
      callback: () => void,
    ) => {
      callback();
      return {} as NodeJS.Timeout;
    }) as typeof setTimeout);
    let deltaAttempts = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        deltaAttempts += 1;
        if (deltaAttempts === 1) {
          return jsonResponse({ error: { code: 'TooManyRequests' } }, 429, {
            'Retry-After': '2',
          });
        }
      }
      return defaultGraphFetch(parsed, init);
    });
    const adapter = new MicrosoftGraphConnectorAdapter();

    await expect(adapter.pullPage(input(null))).resolves.toBeDefined();

    expect(deltaAttempts).toBe(2);
    expect(timeout).toHaveBeenCalledWith(expect.any(Function), 2_000);
    timeout.mockRestore();
  });

  it('never retries the refresh-token POST when its outcome fails', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: 'temporarily_unavailable' }, 503),
    );
    const adapter = new MicrosoftGraphConnectorAdapter();

    await expect(
      adapter.prepareCredential({
        connectorId: 'connector-1',
        providerTenantId: process.env.MICROSOFT_TENANT_ID!,
        providerMailboxId: 'mailbox-object',
        ownership: 'PERSONAL',
        credential: { token: 'refresh-token' },
      }),
    ).rejects.toThrow('Microsoft OAuth token refresh failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST');
  });

  it.each([
    'invalid_grant',
    'interaction_required',
    'AADSTS53003_ConditionalAccessBlocked',
  ])(
    'classifies Microsoft %s refresh denial as provider-neutral reauthorization',
    async (providerCode) => {
      fetchMock.mockResolvedValue(
        jsonResponse(
          { error: providerCode, error_description: 'redacted' },
          400,
        ),
      );
      const adapter = new MicrosoftGraphConnectorAdapter();

      await expect(
        adapter.prepareCredential({
          connectorId: 'connector-1',
          providerTenantId: process.env.MICROSOFT_TENANT_ID!,
          providerMailboxId: 'mailbox-object',
          ownership: 'PERSONAL',
          credential: { token: 'refresh-token' },
        }),
      ).rejects.toBeInstanceOf(EmailConnectorReauthRequiredError);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('fails tenant drift before token or Graph access', async () => {
    const adapter = new MicrosoftGraphConnectorAdapter();

    await expect(
      adapter.prepareCredential({
        connectorId: 'connector-1',
        providerTenantId: '22222222-2222-4222-8222-222222222222',
        providerMailboxId: 'mailbox-object',
        ownership: 'PERSONAL',
        credential: { token: 'refresh-token' },
      }),
    ).rejects.toBeInstanceOf(EmailConnectorReauthRequiredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails preflight when Microsoft omits the required replacement refresh token', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        access_token: 'access-token',
        token_type: 'Bearer',
        expires_in: 3600,
      }),
    );
    const adapter = new MicrosoftGraphConnectorAdapter();

    await expect(
      adapter.prepareCredential({
        connectorId: 'connector-1',
        providerTenantId: process.env.MICROSOFT_TENANT_ID!,
        providerMailboxId: 'mailbox-object',
        ownership: 'PERSONAL',
        credential: { token: 'refresh-token' },
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_MICROSOFT_TOKEN_RESPONSE_INVALID',
      }),
    });
  });

  it('seals a body-free attachment manifest and loads body and raw attachment lazily', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-lazy' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (parsed.pathname.endsWith('/messages/m-lazy/attachments')) {
        expect(parsed.searchParams.get('$select')).toBe(
          'id,name,contentType,size,isInline,contentId',
        );
        expect(parsed.searchParams.get('$top')).toBe('11');
        return jsonResponse({
          value: [
            {
              '@odata.type': '#microsoft.graph.fileAttachment',
              id: 'attachment-1',
              name: 'offer.pdf',
              contentType: 'application/pdf',
              size: 10,
              isInline: false,
              contentId: null,
            },
          ],
        });
      }
      if (
        parsed.pathname.endsWith(
          '/messages/m-lazy/attachments/attachment-1/$value',
        )
      ) {
        return new Response(Buffer.from('attachment'), {
          status: 200,
          headers: { 'content-length': '10' },
        });
      }
      if (
        parsed.pathname.endsWith('/messages/m-lazy') &&
        parsed.searchParams.get('$select') === 'id,body'
      ) {
        return jsonResponse({
          id: 'm-lazy',
          body: { contentType: 'text', content: 'lazy body' },
        });
      }
      return defaultGraphFetch(parsed, init, { hasAttachments: true });
    });
    const adapter = new MicrosoftGraphConnectorAdapter();

    const page = await adapter.pullPage(input(null));
    const message = page.items[0]!.message;

    expect(message).toMatchObject({
      providerMessageId: 'm-lazy',
      providerThreadId: 'thread-m-lazy',
      rfcMessageId: '<m-lazy@example.test>',
      attachments: [
        expect.objectContaining({
          providerAttachmentId: 'attachment-1',
          providerPartPath: 'microsoft-attachment:attachment-1',
          declaredSize: 10,
        }),
      ],
    });
    expect(
      graphCalls().some(([url]) =>
        requestUrl(url).includes('select=id%2Cbody'),
      ),
    ).toBe(false);
    expect(
      graphCalls().some(([url]) => requestUrl(url).endsWith('/$value')),
    ).toBe(false);

    await expect(
      new InboundEmailContentSafetyService().inspect(message),
    ).resolves.toMatchObject({
      status: 'accepted',
      message: { bodyText: 'lazy body', providerMessageId: 'm-lazy' },
    });
    await expect(
      message.attachmentLoader!(message.attachments![0]!),
    ).resolves.toEqual({ encoding: 'buffer', data: Buffer.from('attachment') });
  });

  it('turns an oversized lazy Graph body into a provider-neutral size verdict', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-large' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (
        parsed.pathname.endsWith('/messages/m-large') &&
        parsed.searchParams.get('$select') === 'id,body'
      ) {
        return new Response('{}', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(32 * 1024 * 1024),
          },
        });
      }
      return defaultGraphFetch(parsed, init);
    });
    const adapter = new MicrosoftGraphConnectorAdapter();
    const page = await adapter.pullPage(input(null));

    await expect(
      new InboundEmailContentSafetyService().inspect(page.items[0]!.message),
    ).resolves.toMatchObject({
      status: 'quarantined',
      code: 'EMAIL_BODY_LIMIT',
      providerMessageId: 'm-large',
    });
  });

  it('rejects an attachment that exceeds its sealed declared size', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-1' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (parsed.pathname.endsWith('/messages/m-1/attachments')) {
        return jsonResponse({
          value: [
            {
              '@odata.type': '#microsoft.graph.fileAttachment',
              id: 'attachment-1',
              name: 'offer.pdf',
              contentType: 'application/pdf',
              size: 10,
              isInline: false,
            },
          ],
        });
      }
      if (parsed.pathname.endsWith('/attachments/attachment-1/$value')) {
        return new Response(Buffer.alloc(11), {
          status: 200,
          headers: { 'content-length': '11' },
        });
      }
      return defaultGraphFetch(parsed, init, { hasAttachments: true });
    });
    const adapter = new MicrosoftGraphConnectorAdapter();
    const page = await adapter.pullPage(input(null));
    const message = page.items[0]!.message;

    await expect(
      message.attachmentLoader!(message.attachments![0]!),
    ).rejects.toThrow(
      'Microsoft Graph attachment size changed after observation',
    );
  });

  it('rejects an attachment descriptor substitution before provider access', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-1' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (parsed.pathname.endsWith('/messages/m-1/attachments')) {
        return jsonResponse({
          value: [
            {
              '@odata.type': '#microsoft.graph.fileAttachment',
              id: 'attachment-1',
              name: 'offer.pdf',
              contentType: 'application/pdf',
              size: 10,
              isInline: false,
            },
          ],
        });
      }
      return defaultGraphFetch(parsed, init, { hasAttachments: true });
    });
    const adapter = new MicrosoftGraphConnectorAdapter();
    const page = await adapter.pullPage(input(null));
    const message = page.items[0]!.message;
    fetchMock.mockClear();

    await expect(
      message.attachmentLoader!({
        ...message.attachments![0]!,
        fileName: 'substituted.pdf',
      }),
    ).rejects.toThrow('not part of the captured manifest');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('turns a reference attachment into a lazy controlled failure and continues with the next message', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-reference' }, { id: 'm-next' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (parsed.pathname.endsWith('/messages/m-reference/attachments')) {
        return jsonResponse({
          value: [
            {
              '@odata.type': '#microsoft.graph.referenceAttachment',
              id: 'reference-1',
              name: 'cloud-document.docx',
              contentType:
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              size: 0,
              isInline: false,
            },
          ],
        });
      }
      if (parsed.pathname.endsWith('/messages/m-next/attachments')) {
        return jsonResponse({ value: [] });
      }
      if (
        parsed.pathname.endsWith('/messages/m-reference') &&
        parsed.searchParams.get('$select') === 'id,body'
      ) {
        return jsonResponse({
          id: 'm-reference',
          body: { contentType: 'text', content: 'reference body' },
        });
      }
      return defaultGraphFetch(parsed, init);
    });
    const adapter = new MicrosoftGraphConnectorAdapter();

    const first = await adapter.pullPage(input(null));
    const reference = first.items[0]!.message;
    await expect(
      new InboundEmailContentSafetyService().inspect(reference),
    ).resolves.toMatchObject({ status: 'accepted' });
    await expect(
      reference.attachmentLoader!(reference.attachments![0]!),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_MICROSOFT_ATTACHMENT_UNSUPPORTED',
      }),
    });

    const second = await adapter.pullPage(input(first.nextCursor));
    expect(second.items[0]!.message.providerMessageId).toBe('m-next');
  });

  it('quarantines an incomplete attachment manifest before body or attachment loading', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (isTokenCall(url)) return tokenResponse();
      const parsed = new URL(requestUrl(url));
      if (parsed.pathname.endsWith('/messages/delta')) {
        return jsonResponse({
          value: [{ id: 'm-paged-attachments' }],
          '@odata.deltaLink': `${deltaBase('mailbox-object')}?$deltatoken=done`,
        });
      }
      if (
        parsed.pathname.endsWith('/messages/m-paged-attachments/attachments')
      ) {
        return jsonResponse({
          value: [
            {
              '@odata.type': '#microsoft.graph.fileAttachment',
              id: 'attachment-1',
              name: 'offer.pdf',
              contentType: 'application/pdf',
              size: 10,
              isInline: false,
            },
          ],
          '@odata.nextLink':
            'https://graph.microsoft.com/v1.0/users/mailbox-object/mailFolders/inbox/messages/m-paged-attachments/attachments?$skiptoken=next',
        });
      }
      return defaultGraphFetch(parsed, init, { hasAttachments: true });
    });
    const adapter = new MicrosoftGraphConnectorAdapter();
    const page = await adapter.pullPage(input(null));

    await expect(
      new InboundEmailContentSafetyService().inspect(page.items[0]!.message),
    ).resolves.toMatchObject({
      status: 'quarantined',
      code: 'EMAIL_MICROSOFT_ATTACHMENT_MANIFEST_TRUNCATED',
      providerMessageId: 'm-paged-attachments',
    });
    expect(
      graphCalls().some(([url]) =>
        requestUrl(url).includes('select=id%2Cbody'),
      ),
    ).toBe(false);
    expect(
      graphCalls().some(([url]) => requestUrl(url).endsWith('/$value')),
    ).toBe(false);
  });

  function input(
    cursor: string | null,
    credentialOverride: Partial<GraphTestCredential> = {},
  ) {
    return {
      connectorId: 'connector-1',
      folderKey: 'INBOX',
      cursor,
      credential: {
        token: 'access-token',
        targetMailboxId: 'mailbox-object',
        targetMailboxKind: 'personal',
        ...credentialOverride,
      },
      limit: 25,
    };
  }

  function graphCalls() {
    return fetchMock.mock.calls.filter(([url]) => !isTokenCall(url));
  }
});

interface GraphTestCredential {
  token: string;
  targetMailboxId: string;
  targetMailboxKind: 'personal' | 'shared';
}

function isTokenCall(url: RequestInfo | URL): boolean {
  return requestUrl(url).includes('login.microsoftonline.com');
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function tokenResponse(): Response {
  return jsonResponse({
    access_token: 'access-token',
    refresh_token: 'replacement-refresh-token',
    token_type: 'Bearer',
    expires_in: 3600,
  });
}

function deltaBase(targetMailboxId: string): string {
  return `https://graph.microsoft.com/v1.0/users/${targetMailboxId}/mailFolders/inbox/messages/delta`;
}

async function defaultFetch(
  url: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  if (isTokenCall(url)) return tokenResponse();
  return defaultGraphFetch(new URL(requestUrl(url)), init);
}

function defaultGraphFetch(
  url: URL,
  _init?: RequestInit,
  override: { hasAttachments?: boolean } = {},
): Response {
  if (url.pathname.endsWith('/messages/delta')) {
    const mailbox = url.pathname.split('/users/')[1]!.split('/')[0]!;
    return jsonResponse({
      value: [{ id: 'm-1' }],
      '@odata.deltaLink': `${deltaBase(mailbox)}?$deltatoken=delta-1`,
    });
  }
  if (url.pathname.endsWith('/attachments')) {
    return jsonResponse({ value: [] });
  }
  const messageId = url.pathname.split('/messages/')[1]?.split('/')[0] ?? 'm-1';
  return jsonResponse({
    id: messageId,
    conversationId: `thread-${messageId}`,
    internetMessageId: `<${messageId}@example.test>`,
    from: {
      emailAddress: {
        address: `${messageId}@example.test`,
        name: `Sender ${messageId}`,
      },
    },
    subject: `Subject ${messageId}`,
    receivedDateTime: '2026-07-18T07:00:00.000Z',
    hasAttachments: override.hasAttachments ?? false,
  });
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
