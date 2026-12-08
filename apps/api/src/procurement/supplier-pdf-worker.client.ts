import {
  PdfPageLimitError,
  PdfResourceLimitError,
  PdfSandboxUnavailableError,
  SUPPLIER_PDF_MAX_OUTPUT_BYTES,
  type SupplierPdfParser,
  type SupplierNativeParseOptions,
  type SupplierPdfText,
  type NativeTextSegment,
} from './supplier-document-extraction.service';
import {
  SUPPLIER_EVIDENCE_MAX_PDF_PAGES,
  SUPPLIER_EVIDENCE_MAX_TEXT_CHARS,
} from './supplier-response-evidence.types';

type FetchImplementation = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type WorkerResponse =
  | ({ ok: true } & SupplierPdfText)
  | { ok: false; code: string; message: string };

const DEFAULT_TIMEOUT_MS = 135_000;

export class RemoteSupplierPdfParser implements SupplierPdfParser {
  private readonly baseUrl: URL;
  private readonly fetchImpl: FetchImplementation;
  private readonly timeoutMs: number;

  constructor(
    private readonly options: {
      url: string;
      token: string;
      timeoutMs?: number;
      fetchImpl?: FetchImplementation;
    },
  ) {
    this.baseUrl = new URL(
      options.url.endsWith('/') ? options.url : `${options.url}/`,
    );
    if (!['http:', 'https:'].includes(this.baseUrl.protocol)) {
      throw new Error('Supplier PDF worker URL must use HTTP or HTTPS');
    }
    if (options.token.length < 32) {
      throw new Error(
        'Supplier PDF worker token must contain at least 32 characters',
      );
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    // One text request can consume two 15-second child-parser slots and wait
    // behind the worker's three admitted requests. Keep the client deadline
    // beyond that bounded worst case so valid queued work is not abandoned.
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async getInfo(
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<{ total: number }> {
    const result = await this.parse('info', buffer, options);
    return { total: result.total };
  }

  getText(
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierPdfText> {
    return this.parse('text', buffer, options);
  }

  private async parse(
    mode: 'info' | 'text',
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierPdfText> {
    const endpoint = new URL('v1/pdf/parse', this.baseUrl);
    endpoint.searchParams.set('mode', mode);
    const budget = options?.remainingBudgetMs;
    if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0))
      throw new PdfResourceLimitError('PDF preparation budget exhausted');
    const remaining =
      budget === undefined
        ? undefined
        : Math.min(180_000, Math.max(1, Math.floor(budget)));
    const signal = AbortSignal.any([
      AbortSignal.timeout(
        Math.min(this.timeoutMs, remaining ?? this.timeoutMs),
      ),
      ...(options?.signal ? [options.signal] : []),
    ]);
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint.toString(), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.options.token}`,
          'Content-Type': 'application/pdf',
          ...(remaining === undefined
            ? {}
            : { 'X-Pdf-Budget-Ms': String(remaining) }),
        },
        body: new Uint8Array(buffer),
        redirect: 'error',
        signal,
      });
    } catch (error) {
      if (signal.aborted)
        throw new PdfResourceLimitError(
          'PDF preparation cancelled or timed out',
        );
      throw new PdfSandboxUnavailableError(
        `Isolated PDF worker request failed: ${this.message(error)}`,
      );
    }

    let payload: WorkerResponse;
    try {
      payload = await this.readPayload(response, signal);
    } catch {
      if (signal.aborted)
        throw new PdfResourceLimitError(
          'PDF preparation cancelled or timed out',
        );
      throw new PdfSandboxUnavailableError(
        `Isolated PDF worker returned HTTP ${response.status} without a valid response`,
      );
    }

    if (
      !payload ||
      typeof payload !== 'object' ||
      typeof payload.ok !== 'boolean'
    ) {
      throw new PdfSandboxUnavailableError(
        'Isolated PDF worker returned an invalid response shape',
      );
    }
    if (!payload.ok) {
      if (payload.code === 'PDF_RESOURCE_LIMIT_EXCEEDED') {
        throw new PdfResourceLimitError(payload.message);
      }
      if (payload.code === 'PDF_PAGE_LIMIT_EXCEEDED') {
        throw new PdfPageLimitError(payload.message);
      }
      if (payload.code === 'PDF_SANDBOX_UNAVAILABLE') {
        throw new PdfSandboxUnavailableError(payload.message);
      }
      if (!response.ok && response.status !== 422) {
        throw new PdfSandboxUnavailableError(
          `Isolated PDF worker rejected the request: ${payload.code}`,
        );
      }
      throw new Error(
        payload.message || payload.code || 'PDF worker rejected the document',
      );
    }
    if (
      !response.ok ||
      !Number.isInteger(payload.total) ||
      payload.total < 1 ||
      payload.total > SUPPLIER_EVIDENCE_MAX_PDF_PAGES ||
      typeof payload.text !== 'string' ||
      payload.text.length > SUPPLIER_EVIDENCE_MAX_TEXT_CHARS
    ) {
      throw new PdfSandboxUnavailableError(
        'Isolated PDF worker returned an invalid successful response',
      );
    }
    if (
      payload.segments !== undefined &&
      !this.validSegments(payload.segments, payload.text, payload.total)
    )
      throw new PdfSandboxUnavailableError(
        'Isolated PDF worker returned invalid page coordinates',
      );
    return {
      total: payload.total,
      text: payload.text,
      ...(payload.segments ? { segments: payload.segments } : {}),
    };
  }

  private validSegments(
    segments: NativeTextSegment[],
    text: string,
    total: number,
  ): boolean {
    return (
      Array.isArray(segments) &&
      segments.length <= total &&
      segments.every(
        (segment, index) =>
          segment &&
          segment.kind === 'literal' &&
          Number.isSafeInteger(segment.start) &&
          Number.isSafeInteger(segment.end) &&
          segment.start >= 0 &&
          segment.end >= segment.start &&
          segment.end <= text.length &&
          Number.isInteger(segment.page) &&
          segment.page! >= 1 &&
          segment.page! <= total &&
          (index === 0 ||
            (segment.start >= segments[index - 1]!.end &&
              segment.page! > segments[index - 1]!.page!)),
      )
    );
  }

  private async readPayload(
    response: Response,
    signal: AbortSignal,
  ): Promise<WorkerResponse> {
    if (!response.body) {
      throw new Error('response body is empty');
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    const abort = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      while (true) {
        if (signal.aborted)
          throw new PdfResourceLimitError('PDF response cancelled');
        const { done, value } = await reader.read();
        if (signal.aborted)
          throw new PdfResourceLimitError('PDF response cancelled');
        if (done) break;
        bytes += value.byteLength;
        if (bytes > SUPPLIER_PDF_MAX_OUTPUT_BYTES) {
          await reader.cancel();
          throw new Error('response exceeds the bounded output limit');
        }
        chunks.push(Buffer.from(value));
      }
      return JSON.parse(
        Buffer.concat(chunks).toString('utf8'),
      ) as WorkerResponse;
    } finally {
      signal.removeEventListener('abort', abort);
      reader.releaseLock();
    }
  }

  private message(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(
      0,
      200,
    );
  }
}

export function configuredSupplierPdfParser(): RemoteSupplierPdfParser | undefined {
  const url = process.env.SUPPLIER_PDF_WORKER_URL?.trim();
  const token = process.env.SUPPLIER_PDF_WORKER_TOKEN?.trim();
  if (url && token) return new RemoteSupplierPdfParser({ url, token });
}
