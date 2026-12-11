import { createHash } from 'node:crypto';
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument */
import { BadRequestException } from '@nestjs/common';
import type { AiClientFactory } from '../ai/ai-client.factory';
import { stableStringify } from '../common/idempotency.service';
import {
  InboxSupplierParserService,
  SUPPLIER_OFFER_PARSE_MAX_EVIDENCE_CHARS,
} from './inbox-supplier-parser.service';

describe('InboxSupplierParserService', () => {
  function setup() {
    const create = jest.fn().mockResolvedValue({
      id: 'chatcmpl-supplier-1',
      choices: [
        {
          message: {
            content: JSON.stringify({
              supplierCompanyName: 'Supplier Ltd',
              lines: [],
            }),
          },
        },
      ],
    });
    const aiFactory = {
      getClientBundle: jest.fn().mockResolvedValue({
        config: { model: 'gpt-test', providerCode: 'openai' },
        client: {
          chat: { completions: { create } },
        },
      }),
    } as unknown as AiClientFactory;
    return { service: new InboxSupplierParserService(aiFactory), create };
  }

  const input = {
    untrustedEvidence: {
      responseId: 'response-1',
      evidenceManifestHash: 'manifest-hash',
      bundleHash: 'bundle-hash',
      subject: 'Offer',
      senderText: 'supplier@example.com',
      body: {
        artifactId: 'body-artifact',
        text: 'Body quote',
        byteHash: 'body-hash',
        textHash: 'body-hash',
      },
      attachments: [
        {
          artifactId: 'artifact-1',
          extractionId: 'extraction-1',
          ordinal: 1,
          fileName: 'quote.csv',
          detectedMimeType: 'text/csv',
          byteHash: 'byte-hash',
          text: 'SKU,PRICE\nA,5',
          textHash: 'text-hash',
          extractionResultHash: 'result-hash',
          extractorKind: 'csv_native',
          extractorVersion: 'v1',
        },
      ],
    },
    inquiry: {
      id: 'inquiry-1',
      inquiryNo: 'INQ-1',
      lines: [
        {
          lineNo: 1,
          requestedText: 'Widget A',
          quantity: '10',
          uom: 'pcs',
          supplierProductCode: 'A',
        },
      ],
    },
  };

  it.each(['graduated', null])('retains the quoted thresholds and explicit or missing mode (%s)', async mode => {
    const { service, create } = setup();
    const tiers = [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '20', unitPrice: '11' }];
    create.mockResolvedValueOnce({ id: 'tier-example', choices: [{ message: { content: JSON.stringify({ lines: [{
      inquiryLineNo: 1, priceSchedule: { mode, tiers }, supplierCode: 'A',
    }] }) } }] });
    const { parsed } = await service.parseEvidence(input);
    if (mode === null) {
      expect(parsed.lines[0]?.priceSchedule).toBeUndefined();
      expect(parsed.lines[0]?.unconfirmedTiers).toEqual(tiers);
    } else expect(parsed.lines[0]?.priceSchedule).toEqual({ mode, tiers });
  });

  it('sends one JSON untrustedEvidence object and returns provider provenance and input hash', async () => {
    const { service, create } = setup();

    await expect(service.parseEvidence(input)).resolves.toMatchObject({
      provider: 'openai',
      providerResponseId: 'chatcmpl-supplier-1',
      model: 'gpt-test',
      parserInputHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      parsed: { supplierCompanyName: 'Supplier Ltd' },
    });

    const call = create.mock.calls[0]?.[0];
    const userContent = call.messages.find(
      (message: { role: string }) => message.role === 'user',
    )?.content;
    expect(JSON.parse(userContent)).toEqual(input);
    expect(userContent).not.toContain('<email>');
    expect(userContent).not.toContain('<inquiry>');
  });

  it('fails visibly before the provider when evidence exceeds the limit', async () => {
    const { service, create } = setup();
    const oversized = {
      ...input,
      untrustedEvidence: {
        ...input.untrustedEvidence,
        body: {
          text: 'x'.repeat(SUPPLIER_OFFER_PARSE_MAX_EVIDENCE_CHARS + 1),
          textHash: 'oversized',
        },
      },
    };

    await expect(service.parseEvidence(oversized)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('bounds the complete serialized provider input, including inquiry text, without slicing', async () => {
    const { service, create } = setup();
    const oversizedInquiry = {
      ...input,
      inquiry: {
        ...input.inquiry,
        lines: [
          {
            ...input.inquiry.lines[0]!,
            requestedText: `sentinel-start-${'y'.repeat(
              SUPPLIER_OFFER_PARSE_MAX_EVIDENCE_CHARS,
            )}-sentinel-end`,
          },
        ],
      },
    };

    await expect(service.parseEvidence(oversizedInquiry)).rejects.toMatchObject(
      {
        response: expect.objectContaining({
          code: 'SUPPLIER_PARSE_EVIDENCE_LIMIT_EXCEEDED',
          message: expect.stringContaining('not truncated'),
        }),
      },
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('sends a long under-limit evidence bundle intact and hashes the exact canonical input', async () => {
    const { service, create } = setup();
    const bodyTail = 'BODY-TAIL-SENTINEL';
    const attachmentTail = 'LAST-ATTACHMENT-TAIL-SENTINEL';
    const inquiryTail = 'INQUIRY-TAIL-SENTINEL';
    const longInput = {
      ...input,
      untrustedEvidence: {
        ...input.untrustedEvidence,
        body: {
          ...input.untrustedEvidence.body,
          text: `${'b'.repeat(30_000)}${bodyTail}`,
        },
        attachments: [
          input.untrustedEvidence.attachments[0]!,
          {
            ...input.untrustedEvidence.attachments[0]!,
            artifactId: 'artifact-last',
            extractionId: 'extraction-last',
            ordinal: 2,
            fileName: 'quote-last.txt',
            text: `${'a'.repeat(30_000)}${attachmentTail}`,
          },
        ],
      },
      inquiry: {
        ...input.inquiry,
        lines: [
          {
            ...input.inquiry.lines[0]!,
            requestedText: `${'q'.repeat(30_000)}${inquiryTail}`,
          },
        ],
      },
    };
    const expectedCanonical = stableStringify(longInput);
    const expectedHash = createHash('sha256')
      .update(expectedCanonical)
      .digest('hex');

    expect(expectedCanonical.length).toBeGreaterThan(50_000);
    expect(expectedCanonical.length).toBeLessThan(
      SUPPLIER_OFFER_PARSE_MAX_EVIDENCE_CHARS,
    );

    await expect(service.parseEvidence(longInput)).resolves.toMatchObject({
      parserInputCanonical: expectedCanonical,
      parserInputHash: expectedHash,
    });

    const call = create.mock.calls[0]?.[0];
    const userContent = call.messages.find(
      (message: { role: string }) => message.role === 'user',
    )?.content;
    expect(userContent).toBe(expectedCanonical);
    expect(userContent).toContain(bodyTail);
    expect(userContent).toContain(attachmentTail);
    expect(userContent).toContain(inquiryTail);
    expect(JSON.parse(userContent)).toEqual(longInput);
  });

  it('rejects boolean and array numeric coercions before a checkpoint can be created', async () => {
    const { service, create } = setup();
    create.mockResolvedValueOnce({
      id: 'chatcmpl-malformed-numeric',
      choices: [
        {
          message: {
            content: JSON.stringify({
              supplierCompanyName: 'Supplier Ltd',
              lines: [
                {
                  inquiryLineNo: 1,
                  supplierCode: 'A',
                  productName: 'Widget A',
                  unitPrice: true,
                  quantity: [],
                  notQuoted: false,
                },
              ],
            }),
          },
        },
      ],
    });

    await expect(service.parseEvidence(input)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_PARSE_PROVIDER_OUTPUT_INVALID',
      }),
    });
  });

  it('rejects impossible provider dates while accepting narrow decimal strings', async () => {
    const { service, create } = setup();
    create.mockResolvedValueOnce({
      id: 'chatcmpl-malformed-date',
      choices: [
        {
          message: {
            content: JSON.stringify({
              supplierCompanyName: 'Supplier Ltd',
              lines: [],
              totalAmount: '10.50',
              validUntil: '2026-02-31',
            }),
          },
        },
      ],
    });
    await expect(service.parseEvidence(input)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_PARSE_PROVIDER_OUTPUT_INVALID',
      }),
    });

    create.mockResolvedValueOnce({
      id: 'chatcmpl-valid-decimal',
      choices: [
        {
          message: {
            content: JSON.stringify({
              supplierCompanyName: 'Supplier Ltd',
              lines: [],
              totalAmount: '10.50',
              validUntil: '2026-02-28',
            }),
          },
        },
      ],
    });
    await expect(service.parseEvidence(input)).resolves.toMatchObject({
      parsed: { totalAmount: 10.5, validUntil: '2026-02-28' },
    });
  });
});
