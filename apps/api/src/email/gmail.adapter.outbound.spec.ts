interface GmailSendRequest {
  requestBody: { raw: string };
}

const gmailSend = jest.fn<
  Promise<{ data: { id: string } }>,
  [GmailSendRequest]
>();
const gmailList = jest.fn();

jest.mock('googleapis', () => ({
  google: {
    auth: {
      OAuth2: jest.fn().mockImplementation(() => ({
        setCredentials: jest.fn(),
      })),
    },
    gmail: jest.fn(() => ({
      users: {
        messages: {
          send: gmailSend,
          list: gmailList,
        },
      },
    })),
  },
}));

import { GmailAdapter } from './gmail.adapter';

describe('GmailAdapter outbound evidence', () => {
  const adapter = new GmailAdapter({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    redirectUri: 'http://localhost/callback',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
  });

  beforeEach(() => jest.clearAllMocks());

  it('round-trips a Russian subject and text/HTML bodies with safe MIME encoding', async () => {
    gmailSend.mockResolvedValue({ data: { id: 'gmail-provider-id' } });
    const subject = 'Запрос цены на промышленный инструмент';
    const bodyText = 'Здравствуйте! Просим предоставить цену и срок поставки.';
    const bodyHtml = '<p>Здравствуйте! Просим предоставить <b>цену</b>.</p>';

    await expect(
      adapter.sendEmail('supplier@example.test', subject, bodyHtml, {
        bodyText,
        messageId: '<delivery-1@toplegen.local>',
      }),
    ).resolves.toEqual({ messageId: 'gmail-provider-id' });

    const request = gmailSend.mock.calls[0]![0];
    const raw = request.requestBody.raw;
    const mime = Buffer.from(raw, 'base64url').toString('utf8');
    expect(mime).toContain('Message-ID: <delivery-1@toplegen.local>');
    expect(mime).toContain('Content-Type: multipart/alternative');
    expect(mime).toContain('Content-Type: text/plain; charset="utf-8"');
    expect(mime).toContain('Content-Type: text/html; charset="utf-8"');
    expect(mime).not.toContain('quoted-printable');
    expect(decodeSubject(mime)).toBe(subject);
    expect(decodeBodyPart(mime, 'text/plain')).toBe(bodyText);
    expect(decodeBodyPart(mime, 'text/html')).toBe(bodyHtml);
  });

  it('round-trips Hebrew bodies through the attachment MIME branch', async () => {
    gmailSend.mockResolvedValue({ data: { id: 'gmail-attachment-id' } });
    const subject = 'בקשה להצעת מחיר';
    const bodyText = 'שלום, נא לשלוח מחיר וזמן אספקה.';
    const bodyHtml = '<p dir="rtl">שלום, נא לשלוח <b>מחיר</b>.</p>';

    await adapter.sendEmail('supplier@example.test', subject, bodyHtml, {
      bodyText,
      messageId: '<delivery-he@toplegen.local>',
      attachments: [
        {
          filename: 'request.txt',
          mimeType: 'text/plain',
          contentBase64: Buffer.from('attachment evidence').toString('base64'),
        },
      ],
    });

    const request = gmailSend.mock.calls[0]![0];
    const mime = Buffer.from(request.requestBody.raw, 'base64url').toString(
      'utf8',
    );
    expect(mime).toContain('Content-Type: multipart/mixed');
    expect(mime).not.toContain('quoted-printable');
    expect(decodeSubject(mime)).toBe(subject);
    expect(decodeBodyPart(mime, 'text/plain')).toBe(bodyText);
    expect(decodeBodyPart(mime, 'text/html')).toBe(bodyHtml);
  });

  it('queries the Gmail sent mailbox by RFC Message-ID', async () => {
    gmailList.mockResolvedValue({
      data: { messages: [{ id: 'gmail-sent-id' }] },
    });

    await expect(
      adapter.findSentByMessageId('<delivery-2@toplegen.local>'),
    ).resolves.toEqual({ messageId: 'gmail-sent-id' });
    expect(gmailList).toHaveBeenCalledWith({
      userId: 'me',
      q: 'in:sent rfc822msgid:delivery-2@toplegen.local',
      maxResults: 1,
    });
  });

  it('returns null when Gmail has no matching sent message', async () => {
    gmailList.mockResolvedValue({ data: { messages: [] } });

    await expect(
      adapter.findSentByMessageId('<missing@toplegen.local>'),
    ).resolves.toBeNull();
  });
});

function decodeSubject(mime: string): string {
  const encoded = /Subject: =\?UTF-8\?B\?([^?]+)\?=/i.exec(mime)?.[1];
  if (!encoded) throw new Error('Encoded UTF-8 subject is missing');
  return Buffer.from(encoded, 'base64').toString('utf8');
}

function decodeBodyPart(
  mime: string,
  contentType: 'text/plain' | 'text/html',
): string {
  const marker = [
    `Content-Type: ${contentType}; charset="utf-8"`,
    'Content-Transfer-Encoding: base64',
    '',
  ].join('\r\n');
  const start = mime.indexOf(marker);
  if (start < 0) throw new Error(`${contentType} MIME part is missing`);
  const encoded = mime
    .slice(start + marker.length)
    .split('\r\n\r\n', 1)[0]!
    .replace(/\r\n/g, '');
  return Buffer.from(encoded, 'base64').toString('utf8');
}
