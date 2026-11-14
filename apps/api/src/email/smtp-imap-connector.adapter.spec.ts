import { EmailConnectorProvider } from '@prisma/client';
import { Readable } from 'node:stream';
import {
  SMTP_IMAP_CREDENTIAL_PURPOSE,
  SMTP_IMAP_CREDENTIAL_TYPE,
  SmtpImapConnectorAdapter,
  buildProviderMessageId,
  encodeCursor,
  parseCursor,
  parseMimeStreamBounded,
  prepareMessagePageSequentially,
} from './smtp-imap-connector.adapter';

const connectorId = '11111111-1111-4111-8111-111111111111';

function makeAdapter() {
  const profile = {
    tenantId: 'tenant-a',
    connectorId,
    provider: EmailConnectorProvider.SMTP_IMAP,
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpSecurityMode: 'STARTTLS_REQUIRED',
    smtpUser: 'sales@example.com',
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapSecurityMode: 'IMPLICIT_TLS',
    imapUser: 'sales@example.com',
    fromName: 'Sales',
    fromEmail: 'sales@example.com',
    lastVerifiedAt: new Date(),
    lastReadOkAt: null,
    lastReadErrorAt: null,
    lastReadErrorCode: null,
    consecutiveReadErrors: 0,
    readPollPaused: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const prisma = {
    emailSmtpImapProfile: {
      findFirst: jest.fn().mockResolvedValue(profile),
    },
  };
  const endpoint = {
    hostname: profile.imapHost,
    port: 993,
    purpose: 'imap_implicit_tls',
    pinnedAddress: '1.1.1.1',
    family: 4,
    addressClass: 'public',
    tlsServername: profile.imapHost,
  };
  const policy = {
    resolveForConnection: jest.fn().mockResolvedValue(endpoint),
  };
  const page = { items: [], nextCursor: null, hasMore: false };
  const puller = { pull: jest.fn().mockResolvedValue(page) };
  return {
    adapter: new SmtpImapConnectorAdapter(
      prisma as never,
      policy as never,
      puller,
    ),
    prisma,
    policy,
    puller,
    profile,
    page,
  };
}

function pullInput(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: 'tenant-a',
    connectorId,
    providerTenantId: 'smtp:smtp.example.com:587|imap:imap.example.com:993',
    providerMailboxId: 'sales@example.com',
    ownership: 'PERSONAL' as const,
    folderKey: 'INBOX',
    cursor: null,
    credential: {
      version: 1 as const,
      smtpPassword: 'smtp-app-password',
      imapPassword: 'imap-app-password',
    },
    credentialGeneration: 3,
    lifecycleGeneration: 7,
    restoreGeneration: 2n,
    assertCurrent: jest.fn().mockResolvedValue(undefined),
    limit: 50,
    ...overrides,
  };
}

describe('SmtpImapConnectorAdapter', () => {
  it('uses the provider-neutral encrypted credential contract', () => {
    const { adapter } = makeAdapter();
    expect(adapter.provider).toBe(EmailConnectorProvider.SMTP_IMAP);
    expect(adapter.credentialType).toBe(SMTP_IMAP_CREDENTIAL_TYPE);
    expect(adapter.credentialPurpose).toBe(SMTP_IMAP_CREDENTIAL_PURPOSE);
  });

  it('re-resolves and pins IMAP immediately before every stateless pull', async () => {
    const { adapter, policy, puller, page, profile } = makeAdapter();
    const input = pullInput();

    await expect(adapter.pullPage(input)).resolves.toBe(page);
    await expect(adapter.pullPage(input)).resolves.toBe(page);

    expect(policy.resolveForConnection).toHaveBeenCalledTimes(2);
    expect(policy.resolveForConnection).toHaveBeenCalledWith({
      hostname: profile.imapHost,
      port: profile.imapPort,
      purpose: 'imap_implicit_tls',
    });
    expect(puller.pull).toHaveBeenLastCalledWith(
      expect.objectContaining({
        connectorId,
        profile,
        credential: input.credential,
        // Jest asymmetric matchers are intentionally typed as any.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        endpoint: expect.objectContaining({
          pinnedAddress: '1.1.1.1',
          tlsServername: 'imap.example.com',
        }),
      }),
    );
  });

  it('fails closed for paused profiles, unsupported folders and malformed credentials', async () => {
    const { adapter, prisma, policy, puller, profile } = makeAdapter();
    await expect(
      adapter.pullPage(
        pullInput({
          folderKey: 'Sent',
          credential: {},
          limit: 10,
        }),
      ),
    ).rejects.toThrow('SMTP_IMAP_FOLDER_UNSUPPORTED');

    await expect(
      adapter.pullPage(
        pullInput({
          credential: { version: 1, smtpPassword: '', imapPassword: 'x' },
          limit: 10,
        }),
      ),
    ).rejects.toThrow('SMTP_IMAP_CREDENTIAL_INVALID');

    prisma.emailSmtpImapProfile.findFirst.mockResolvedValue({
      ...profile,
      readPollPaused: true,
    });
    await expect(
      adapter.pullPage(
        pullInput({
          credential: {
            version: 1,
            smtpPassword: 'smtp-password',
            imapPassword: 'imap-password',
          },
          limit: 10,
        }),
      ),
    ).rejects.toThrow('SMTP_IMAP_READ_PAUSED');
    expect(policy.resolveForConnection).not.toHaveBeenCalled();
    expect(puller.pull).not.toHaveBeenCalled();
  });

  it('rechecks the generation fence after DNS and before opening IMAP', async () => {
    const { adapter, policy, puller } = makeAdapter();
    const assertCurrent = jest
      .fn()
      .mockRejectedValue(new Error('EMAIL_SYNC_LEASE_LOST'));

    await expect(
      adapter.pullPage(pullInput({ assertCurrent })),
    ).rejects.toThrow('EMAIL_SYNC_LEASE_LOST');

    expect(policy.resolveForConnection).toHaveBeenCalledTimes(1);
    expect(assertCurrent).toHaveBeenCalledTimes(1);
    expect(puller.pull).not.toHaveBeenCalled();
  });
});

describe('SMTP/IMAP cursor and immutable identity', () => {
  it('round-trips a bounded UIDVALIDITY cursor and rejects malformed state', () => {
    const cursor = encodeCursor({
      version: 1,
      uidValidity: '998877',
      lastUid: 42,
    });
    expect(parseCursor(cursor)).toEqual({
      version: 1,
      uidValidity: '998877',
      lastUid: 42,
    });
    expect(() => parseCursor('not-json')).toThrow('SMTP_IMAP_CURSOR_INVALID');
    expect(() =>
      parseCursor(
        Buffer.from(
          JSON.stringify({ version: 1, uidValidity: 'x', lastUid: -1 }),
        ).toString('base64url'),
      ),
    ).toThrow('SMTP_IMAP_CURSOR_INVALID');
  });

  it('binds identity to connector, folder, UIDVALIDITY and UID', () => {
    expect(
      buildProviderMessageId({ connectorId, uidValidity: '998877', uid: 42 }),
    ).toBe(`imap:${connectorId}:INBOX:998877:42`);
    expect(
      buildProviderMessageId({ connectorId, uidValidity: '998878', uid: 42 }),
    ).not.toBe(
      buildProviderMessageId({ connectorId, uidValidity: '998877', uid: 42 }),
    );
  });
});

describe('SMTP/IMAP bounded streaming MIME custody', () => {
  it('preserves an HTML-only body for the content safety quarantine boundary', async () => {
    const html = '<html><body><p>Supplier quote</p></body></html>';
    const raw = [
      'From: Supplier <supplier@example.com>',
      'Subject: HTML quote',
      'Content-Type: text/html; charset=utf-8',
      '',
      html,
      '',
    ].join('\r\n');

    const prepared = await parseMimeStreamBounded(Readable.from([raw]), {
      connectorId,
      uidValidity: '998877',
      uid: 40,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of prepared.message.body.read({
      maxBytes: 2 * 1024 * 1024,
    })) {
      chunks.push(Buffer.from(chunk));
    }
    expect(prepared.message.body.contentType).toBe('text/html');
    expect(Buffer.concat(chunks).toString('utf8')).toContain(html);
    await prepared.dispose();
  });

  it('rejects oversized decoded HTML before MailParser can accumulate it', async () => {
    const raw = [
      'From: Supplier <supplier@example.com>',
      'Subject: Oversized HTML',
      'Content-Type: text/html; charset=utf-8',
      '',
      `<p>${'x'.repeat(2 * 1024 * 1024)}</p>`,
      '',
    ].join('\r\n');

    await expect(
      parseMimeStreamBounded(Readable.from([raw]), {
        connectorId,
        uidValidity: '998877',
        uid: 41,
      }),
    ).rejects.toThrow('SMTP_IMAP_BODY_TOO_LARGE');
  });

  it('rejects oversized delivery-status text before accumulation', async () => {
    const raw = [
      'From: Mailer Daemon <mailer-daemon@example.com>',
      'Subject: Delivery report',
      'Content-Type: message/delivery-status',
      '',
      'x'.repeat(2 * 1024 * 1024 + 1),
      '',
    ].join('\r\n');

    await expect(
      parseMimeStreamBounded(Readable.from([raw]), {
        connectorId,
        uidValidity: '998877',
        uid: 44,
      }),
    ).rejects.toThrow('SMTP_IMAP_BODY_TOO_LARGE');
  });

  // Decodes a deliberately large legacy-charset body to prove the byte cap
  // holds. Jest's default five seconds is enough on an idle machine and not
  // enough when the whole suite runs in parallel, which made this the release
  // gate's most frequent false alarm. The assertion is about bounds, not speed,
  // so the limit is raised rather than the work reduced.
  it('bounds decoded UTF-8 bytes after legacy charset expansion', async () => {
    const headers = Buffer.from(
      [
        'From: Supplier <supplier@example.com>',
        'Subject: Legacy charset',
        'Content-Type: text/plain; charset=iso-8859-1',
        'Content-Transfer-Encoding: 8bit',
        '',
        '',
      ].join('\r\n'),
      'ascii',
    );
    const expandingBody = Buffer.alloc(1024 * 1024 + 1, 0xe9);

    await expect(
      parseMimeStreamBounded(Readable.from([headers, expandingBody]), {
        connectorId,
        uidValidity: '998877',
        uid: 45,
      }),
    ).rejects.toThrow('SMTP_IMAP_BODY_TOO_LARGE');
  }, 30_000);

  it('fails closed for an unknown charset before body accumulation', async () => {
    const raw = [
      'From: Supplier <supplier@example.com>',
      'Subject: Unknown charset',
      'Content-Type: text/plain; charset=x-toplegen-unknown',
      '',
      'x'.repeat(3 * 1024 * 1024),
      '',
    ].join('\r\n');

    await expect(
      parseMimeStreamBounded(Readable.from([raw]), {
        connectorId,
        uidValidity: '998877',
        uid: 46,
      }),
    ).rejects.toThrow('SMTP_IMAP_CHARSET_UNSUPPORTED');
  });

  it('rejects malformed UTF-8 before replacement characters can expand it', async () => {
    const headers = Buffer.from(
      [
        'From: Supplier <supplier@example.com>',
        'Subject: Invalid UTF-8',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: 8bit',
        '',
        '',
      ].join('\r\n'),
      'ascii',
    );

    await expect(
      parseMimeStreamBounded(
        Readable.from([headers, Buffer.alloc(1536 * 1024, 0xff)]),
        {
          connectorId,
          uidValidity: '998877',
          uid: 47,
        },
      ),
    ).rejects.toThrow('SMTP_IMAP_CHARSET_INVALID');
  });

  it('spools decoded attachments lazily and erases temporary custody on dispose', async () => {
    const boundary = 'toplegen-boundary';
    const raw = [
      'From: Supplier <supplier@example.com>',
      'Subject: Quote',
      'Date: Sat, 18 Jul 2026 12:00:00 +0000',
      'Message-ID: <quote@example.com>',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Please see attached.',
      `--${boundary}`,
      'Content-Type: application/pdf; name="quote.pdf"',
      'Content-Disposition: attachment; filename="quote.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('safe-pdf-bytes').toString('base64'),
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const prepared = await parseMimeStreamBounded(Readable.from([raw]), {
      connectorId,
      uidValidity: '998877',
      uid: 42,
    });
    const descriptor = prepared.message.attachments?.[0];
    expect(prepared.message).toMatchObject({
      fromEmail: 'supplier@example.com',
      subject: 'Quote',
      rfcMessageId: '<quote@example.com>',
      attachments: [
        expect.objectContaining({
          fileName: 'quote.pdf',
          declaredSize: Buffer.byteLength('safe-pdf-bytes'),
        }),
      ],
    });
    await expect(
      prepared.message.attachmentLoader!(descriptor!),
    ).resolves.toEqual({
      encoding: 'buffer',
      data: Buffer.from('safe-pdf-bytes'),
    });

    await prepared.dispose();
    await expect(
      prepared.message.attachmentLoader!(descriptor!),
    ).rejects.toThrow('SMTP_IMAP_ATTACHMENT_UNAVAILABLE');
  });

  it('rejects hostile attachment-count MIME during streaming', async () => {
    const boundary = 'too-many-parts';
    const parts = Array.from({ length: 11 }, (_, index) =>
      [
        `--${boundary}`,
        `Content-Type: application/pdf; name="quote-${index}.pdf"`,
        `Content-Disposition: attachment; filename="quote-${index}.pdf"`,
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(`part-${index}`).toString('base64'),
      ].join('\r\n'),
    );
    const raw = [
      'From: Supplier <supplier@example.com>',
      'Subject: Hostile bundle',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      ...parts,
      `--${boundary}--`,
      '',
    ].join('\r\n');

    await expect(
      parseMimeStreamBounded(Readable.from([raw]), {
        connectorId,
        uidValidity: '998877',
        uid: 43,
      }),
    ).rejects.toThrow('SMTP_IMAP_ATTACHMENT_COUNT_LIMIT');
  });

  it('erases earlier temporary custody when a later UID fails', async () => {
    const dispose = jest.fn().mockResolvedValue(undefined);
    const prepare = jest
      .fn()
      .mockResolvedValueOnce({
        message: { providerMessageId: 'first' },
        dispose,
      })
      .mockRejectedValueOnce(new Error('SMTP_IMAP_PARSE_FAILED'));

    await expect(
      prepareMessagePageSequentially(
        {
          connectorId,
          uidValidity: '998877',
          uids: [42, 43],
        },
        prepare as never,
      ),
    ).rejects.toThrow('SMTP_IMAP_PARSE_FAILED');
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
