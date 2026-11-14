import type {
  IncomingEmailData,
  IncomingEmailEnvelope,
} from '../email/email.types';
import {
  INBOUND_EMAIL_MAX_BODY_BYTES,
  InboundEmailContentSafetyService,
} from './inbound-email-content-safety.service';

function message(
  overrides: Partial<IncomingEmailData> = {},
): IncomingEmailData {
  return {
    gmailMessageId: 'gmail-message-a',
    providerMessageId: 'provider-message-a',
    fromEmail: 'supplier@example.com',
    fromName: 'Supplier',
    subject: 'Quotation',
    bodyText: 'Please see the attached quotation.',
    receivedAt: '2026-07-18T00:00:00.000Z',
    attachments: [],
    ...overrides,
  };
}

function lazyMessage(
  chunks: readonly Uint8Array[],
  overrides: Partial<IncomingEmailEnvelope> = {},
): IncomingEmailEnvelope {
  return {
    providerMessageId: 'provider-message-a',
    fromEmail: 'supplier@example.com',
    fromName: 'Supplier',
    subject: 'Quotation',
    receivedAt: '2026-07-18T00:00:00.000Z',
    attachments: [],
    body: {
      contentType: 'text/plain',
      async *read() {
        for (const chunk of chunks) yield await Promise.resolve(chunk);
      },
    },
    ...overrides,
  };
}

describe('InboundEmailContentSafetyService', () => {
  const service = new InboundEmailContentSafetyService();

  it('accepts bounded plain text and immutable safe descriptors without loading bytes', async () => {
    const loader = jest.fn();
    const result = await service.inspect(
      message({
        bodyText: 'Hello\r\nworld',
        attachments: [
          {
            providerAttachmentId: 'part-a',
            providerPartPath: 'gmail-part:1',
            ordinal: 0,
            fileName: 'quote.pdf',
            mimeType: 'application/pdf',
            contentId: null,
            disposition: 'attachment',
            declaredSize: 1024,
          },
        ],
        attachmentLoader: loader,
      }),
    );

    expect(result).toMatchObject({ status: 'accepted' });
    expect(result.status === 'accepted' && result.message.bodyText).toBe(
      'Hello\nworld',
    );
    expect(loader).not.toHaveBeenCalled();
  });

  it('keeps only bounded provider-neutral machine and recipient facts', async () => {
    const result = await service.inspect(
      message({
        machineFacts: {
          recipients: {
            to: [' SALES@Example.com ', 'sales@example.com'],
            cc: ['buyer@example.com'],
          },
          autoSubmitted: 'auto-replied',
          contentType: 'multipart/report; report-type=delivery-status',
          reportType: 'delivery-status',
          inReplyTo: '<outbound@example.com>',
          references: ['<outbound@example.com>', '<outbound@example.com>'],
        },
      }),
    );

    expect(result).toMatchObject({
      status: 'accepted',
      message: {
        machineFacts: {
          recipients: {
            to: ['sales@example.com'],
            cc: ['buyer@example.com'],
          },
          autoSubmitted: 'auto-replied',
          reportType: 'delivery-status',
          inReplyTo: '<outbound@example.com>',
          references: ['<outbound@example.com>'],
        },
      },
    });
  });

  it('quarantines oversized machine metadata instead of persisting provider headers', async () => {
    await expect(
      service.inspect(
        message({
          machineFacts: {
            recipients: { to: ['x'.repeat(2048)], cc: [] },
            autoSubmitted: null,
            contentType: 'text/plain',
            reportType: null,
            inReplyTo: null,
            references: [],
          },
        }),
      ),
    ).resolves.toEqual({
      status: 'quarantined',
      code: 'EMAIL_MACHINE_FACTS_INVALID',
      providerMessageId: 'provider-message-a',
    });
  });

  it('materializes a provider-neutral lazy body only inside the byte boundary', async () => {
    const read = jest.fn(async function* (input: { maxBytes: number }) {
      expect(input.maxBytes).toBe(INBOUND_EMAIL_MAX_BODY_BYTES + 1);
      yield await Promise.resolve(Buffer.from('Hello '));
      yield await Promise.resolve(Buffer.from('world'));
    });
    const result = await service.inspect(
      lazyMessage([], {
        body: { contentType: 'text/plain', read },
      }),
    );

    expect(result).toMatchObject({
      status: 'accepted',
      message: {
        providerMessageId: 'provider-message-a',
        bodyText: 'Hello world',
      },
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('stops the lazy reader at the first over-limit chunk', async () => {
    const pulls: number[] = [];
    const result = await service.inspect(
      lazyMessage([], {
        body: {
          contentType: 'text/plain',
          async *read() {
            pulls.push(1);
            yield await Promise.resolve(
              Buffer.alloc(INBOUND_EMAIL_MAX_BODY_BYTES),
            );
            pulls.push(2);
            yield await Promise.resolve(Buffer.from('x'));
            pulls.push(3);
            yield await Promise.resolve(Buffer.from('must-not-be-read'));
          },
        },
      }),
    );

    expect(result).toEqual({
      status: 'quarantined',
      code: 'EMAIL_BODY_LIMIT',
      providerMessageId: 'provider-message-a',
    });
    expect(pulls).toEqual([1, 2]);
  });

  it.each([
    [
      'active HTML',
      { bodyHtml: '<img src=https://tracker.invalid/x>' },
      'EMAIL_ACTIVE_HTML_REJECTED',
    ],
    [
      'oversized materialized legacy body',
      { bodyText: 'x'.repeat(INBOUND_EMAIL_MAX_BODY_BYTES + 1) },
      'EMAIL_BODY_LIMIT',
    ],
    [
      'header injection',
      { subject: 'safe\r\nBcc: victim@example.com' },
      'EMAIL_HEADER_INVALID',
    ],
    [
      'path-confusing filename',
      {
        attachments: [
          {
            providerAttachmentId: 'part-a',
            providerPartPath: 'part:1',
            ordinal: 0,
            fileName: '../invoice.pdf',
            mimeType: 'application/pdf',
            contentId: null,
            disposition: 'attachment',
            declaredSize: 1,
          },
        ],
      },
      'EMAIL_ATTACHMENT_NAME_UNSAFE',
    ],
    [
      'active attachment',
      {
        attachments: [
          {
            providerAttachmentId: 'part-a',
            providerPartPath: 'part:1',
            ordinal: 0,
            fileName: 'invoice.html',
            mimeType: 'text/html',
            contentId: null,
            disposition: 'attachment',
            declaredSize: 1,
          },
        ],
      },
      'EMAIL_ATTACHMENT_ACTIVE_CONTENT',
    ],
  ])(
    'quarantines %s before Inbox render or byte loading',
    async (_label, hostile, code) => {
      const result = await service.inspect({ ...message(), ...hostile });

      expect(result).toEqual({
        status: 'quarantined',
        code,
        providerMessageId: 'provider-message-a',
      });
    },
  );

  it.each([
    ['null descriptor', { attachments: [null] }],
    [
      'numeric filename',
      {
        attachments: [
          {
            providerAttachmentId: null,
            providerPartPath: 'part:1',
            ordinal: 0,
            fileName: 7,
            mimeType: 'application/pdf',
            contentId: null,
            disposition: null,
            declaredSize: 1,
          },
        ],
      },
    ],
    ['object attachment list', { attachments: { length: 1 } }],
    ['non-string sender', { fromEmail: { address: 'x@example.com' } }],
    [
      'invalid body chunk',
      {
        bodyText: undefined,
        body: {
          contentType: 'text/plain',
          async *read() {
            yield await Promise.resolve('not-bytes');
          },
        },
      },
    ],
  ])(
    'totally quarantines malformed runtime metadata: %s',
    async (_label, hostile) => {
      await expect(
        service.inspect({ ...message(), ...hostile }),
      ).resolves.toMatchObject({
        status: 'quarantined',
      });
    },
  );

  it('does not fabricate a shared identity when the provider id is missing', async () => {
    const withoutIdentity: Record<string, unknown> = { ...message() };
    delete withoutIdentity.providerMessageId;

    await expect(service.inspect(withoutIdentity)).resolves.toEqual({
      status: 'quarantined',
      code: 'EMAIL_PROVIDER_ID_INVALID',
      providerMessageId: null,
    });
  });

  it('rejects excessive aggregate declared attachment bytes without allocating them', async () => {
    const loader = jest.fn();
    const attachments = Array.from({ length: 3 }, (_, ordinal) => ({
      providerAttachmentId: `part-${ordinal}`,
      providerPartPath: `part:${ordinal}`,
      ordinal,
      fileName: `quote-${ordinal}.pdf`,
      mimeType: 'application/pdf',
      contentId: null,
      disposition: 'attachment',
      declaredSize: 25 * 1024 * 1024,
    }));

    await expect(
      service.inspect(message({ attachments, attachmentLoader: loader })),
    ).resolves.toEqual({
      status: 'quarantined',
      code: 'EMAIL_ATTACHMENT_TOTAL_LIMIT',
      providerMessageId: 'provider-message-a',
    });
    expect(loader).not.toHaveBeenCalled();
  });
});
