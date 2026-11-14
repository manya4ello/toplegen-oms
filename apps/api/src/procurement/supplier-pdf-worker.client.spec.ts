/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import {
  PdfResourceLimitError,
  PdfSandboxUnavailableError,
} from './supplier-document-extraction.service';
import { RemoteSupplierPdfParser } from './supplier-pdf-worker.client';

describe('RemoteSupplierPdfParser', () => {
  const token = 'pdf-worker-test-token-0000000000000000';

  it('sends verified PDF bytes only to the configured internal worker', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          total: 1,
          text: 'Supplier SKU-1 price USD 5',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      timeoutMs: 1_000,
      fetchImpl,
    });
    const bytes = Buffer.from('%PDF-1.4\nfixture', 'binary');

    await expect(parser.getText(bytes)).resolves.toEqual({
      total: 1,
      text: 'Supplier SKU-1 price USD 5',
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://pdf-worker:3003/v1/pdf/parse?mode=text',
      expect.objectContaining({
        method: 'POST',
        body: bytes,
        redirect: 'error',
        headers: expect.objectContaining({
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/pdf',
        }),
      }),
    );
  });

  it('maps worker resource rejection without unsafe local fallback', async () => {
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: false,
            code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
            message: 'bounded worker limit exceeded',
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    });

    await expect(
      parser.getInfo(Buffer.from('%PDF-1.4')),
    ).rejects.toBeInstanceOf(PdfResourceLimitError);
  });

  it('fails closed when the isolated worker is unreachable', async () => {
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      timeoutMs: 100,
      fetchImpl: jest.fn().mockRejectedValue(new Error('connection refused')),
    });

    await expect(
      parser.getInfo(Buffer.from('%PDF-1.4')),
    ).rejects.toBeInstanceOf(PdfSandboxUnavailableError);
  });

  it('treats worker authentication failure as sandbox unavailability, not a bad PDF', async () => {
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: false,
            code: 'UNAUTHORIZED',
            message: 'invalid worker token',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    });

    await expect(
      parser.getInfo(Buffer.from('%PDF-1.4')),
    ).rejects.toBeInstanceOf(PdfSandboxUnavailableError);
  });

  it('rejects an oversized worker response before parsing it', async () => {
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest
        .fn()
        .mockResolvedValue(
          new Response('x'.repeat(16 * 1024 * 1024 + 1), { status: 200 }),
        ),
    });

    await expect(
      parser.getText(Buffer.from('%PDF-1.4')),
    ).rejects.toBeInstanceOf(PdfSandboxUnavailableError);
  });

  it('rejects successful payloads outside the documented page and text limits', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, total: 101, text: 'unexpected' }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ok: true, total: 1, text: 'x'.repeat(2_000_001) }),
          { status: 200 },
        ),
      );
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl,
    });

    await expect(
      parser.getText(Buffer.from('%PDF-1.4')),
    ).rejects.toBeInstanceOf(PdfSandboxUnavailableError);
    await expect(
      parser.getText(Buffer.from('%PDF-1.4')),
    ).rejects.toBeInstanceOf(PdfSandboxUnavailableError);
  });

  it('propagates remaining budget and actual page coordinates while retaining absent-budget compatibility', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          total: 2,
          text: '😀 SKU-1 3',
          segments: [{ start: 0, end: 10, page: 2, kind: 'literal' }],
        }),
      ),
    );
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl,
    });
    await expect(
      parser.getText(Buffer.from('%PDF'), { remainingBudgetMs: 250 }),
    ).resolves.toMatchObject({
      segments: [{ start: 0, end: 10, page: 2, kind: 'literal' }],
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Pdf-Budget-Ms': '250' }),
      }),
    );
  });

  it('cancels stalled response streaming when the preparation signal aborts', async () => {
    const cancel = jest.fn();
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode('{'));
      },
      cancel,
    });
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest.fn().mockResolvedValue(new Response(stream)),
    });
    const pending = parser.getText(Buffer.from('%PDF'), {
      signal: controller.signal,
    });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(PdfResourceLimitError);
    expect(cancel).toHaveBeenCalled();
  });

  it('rejects exhausted preparation budgets before sending PDF bytes', async () => {
    const fetchImpl = jest.fn();
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl,
    });
    await expect(
      parser.getText(Buffer.from('%PDF'), { remainingBudgetMs: 0 }),
    ).rejects.toBeInstanceOf(PdfResourceLimitError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects fabricated page offsets from a successful worker response', async () => {
    const parser = new RemoteSupplierPdfParser({
      url: 'http://pdf-worker:3003',
      token,
      fetchImpl: jest
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({
              ok: true,
              total: 1,
              text: 'SKU-1',
              segments: [{ start: 0, end: 99, page: 1, kind: 'literal' }],
            }),
          ),
        ),
    });
    await expect(parser.getText(Buffer.from('%PDF'))).rejects.toBeInstanceOf(
      PdfSandboxUnavailableError,
    );
  });
});
