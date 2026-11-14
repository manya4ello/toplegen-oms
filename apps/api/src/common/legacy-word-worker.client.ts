import type { SupplierNativeParseOptions } from '../procurement/supplier-document-extraction.service';
import { performance } from 'node:perf_hooks';
import {
  LegacyWordError,
  LEGACY_WORD_FAILURE_CODES,
  LEGACY_WORD_MAX_INPUT_BYTES,
  LEGACY_WORD_MAX_RESPONSE_BYTES,
  LEGACY_WORD_MAX_SEGMENTS,
  LEGACY_WORD_MAX_TEXT_UNITS,
  type LegacyWordText,
  type LegacyWordFailureCode,
} from './legacy-word-native';

type FetchImplementation = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

/** Uses the existing internal worker configuration; never parses CFB locally. */
export class RemoteLegacyWordParser {
  private readonly endpoint: URL | undefined;
  private readonly fetchImpl: FetchImplementation;
  constructor(
    private readonly options: {
      url?: string;
      token?: string;
      fetchImpl?: FetchImplementation;
    } = {
      url: process.env.SUPPLIER_PDF_WORKER_URL,
      token: process.env.SUPPLIER_PDF_WORKER_TOKEN,
    },
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    try {
      if (!options.url || !options.token || options.token.length < 32) return;
      const base = new URL(
        options.url.endsWith('/') ? options.url : `${options.url}/`,
      );
      if (
        !['http:', 'https:'].includes(base.protocol) ||
        base.username ||
        base.password ||
        base.search ||
        base.hash
      )
        return;
      this.endpoint = new URL('v1/word/parse', base);
    } catch {
      /* An invalid/missing worker fails closed at the byte boundary. */
    }
  }

  async getText(
    bytes: Buffer,
    options: SupplierNativeParseOptions = {},
  ): Promise<LegacyWordText> {
    if (!this.endpoint) throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
    if (
      bytes.length > LEGACY_WORD_MAX_INPUT_BYTES ||
      options.signal?.aborted ||
      (options.remainingBudgetMs !== undefined &&
        (!Number.isFinite(options.remainingBudgetMs) ||
          options.remainingBudgetMs <= 0))
    )
      throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
    if (!bytes.length) throw new LegacyWordError('WORD_INVALID');
    const remaining = Math.min(
      180_000,
      Math.max(1, Math.floor(options.remainingBudgetMs ?? 135_000)),
    );
    const controller = new AbortController();
    const deadline = performance.now() + Math.min(135_000, remaining);
    const abort = () => controller.abort();
    const timer = setTimeout(abort, Math.min(135_000, remaining));
    timer.unref();
    options.signal?.addEventListener('abort', abort, { once: true });
    try {
      if (options.signal?.aborted) abort();
      if (controller.signal.aborted || performance.now() >= deadline)
        throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
      const response = await this.fetchImpl(this.endpoint.toString(), {
        method: 'POST',
        redirect: 'error',
        body: new Uint8Array(bytes),
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.options.token}`,
          'Content-Type': 'application/msword',
          'X-Word-Budget-Ms': String(remaining),
        },
      });
      const payload: unknown = await this.readPayload(
        response,
        controller.signal,
      );
      if (controller.signal.aborted || performance.now() >= deadline)
        throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
      const shaped = payload as Record<string, unknown>;
      if (shaped.ok === false) {
        const code = shaped.code;
        if (
          typeof code === 'string' &&
          LEGACY_WORD_FAILURE_CODES.includes(code as LegacyWordFailureCode) &&
          ((response.status === 422 && code !== 'WORD_SANDBOX_UNAVAILABLE') ||
            (response.status === 503 && code === 'WORD_SANDBOX_UNAVAILABLE'))
        )
          throw new LegacyWordError(code as LegacyWordFailureCode);
        throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
      }
      if (!response.ok || !this.validSuccess(shaped))
        throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
      if (controller.signal.aborted || performance.now() >= deadline)
        throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
      return {
        text: shaped.text as string,
        segments: shaped.segments as LegacyWordText['segments'],
        coverage: 'unknown',
      };
    } catch (error) {
      if (controller.signal.aborted || performance.now() >= deadline)
        throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
      if (error instanceof LegacyWordError) throw error;
      throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  private validSuccess(payload: Record<string, unknown>): boolean {
    if (
      !exactKeys(payload, ['ok', 'text', 'segments', 'coverage']) ||
      payload.ok !== true ||
      payload.coverage !== 'unknown' ||
      typeof payload.text !== 'string' ||
      payload.text.length > LEGACY_WORD_MAX_TEXT_UNITS ||
      !Array.isArray(payload.segments) ||
      payload.segments.length > LEGACY_WORD_MAX_SEGMENTS
    )
      return false;
    let end = 0;
    for (const value of payload.segments as unknown[]) {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
      const segment = value as Record<string, unknown>;
      if (
        !exactKeys(segment, ['start', 'end', 'kind']) ||
        !Number.isSafeInteger(segment.start) ||
        !Number.isSafeInteger(segment.end) ||
        segment.start !== end ||
        typeof segment.end !== 'number' ||
        segment.end <= end ||
        segment.end > payload.text.length ||
        (segment.kind !== 'literal' && segment.kind !== 'scaffold')
      )
        return false;
      end = segment.end;
    }
    return end === payload.text.length;
  }

  private async readPayload(
    response: Response,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (!response.body) throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
    const reader = response.body.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener('abort', cancel, { once: true });
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      while (true) {
        if (signal.aborted)
          throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
        const { done, value } = await reader.read();
        if (signal.aborted)
          throw new LegacyWordError('WORD_RESOURCE_LIMIT_EXCEEDED');
        if (done) break;
        length += value.byteLength;
        if (length > LEGACY_WORD_MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
        }
        chunks.push(Buffer.from(value));
      }
      return JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
      ) as unknown;
    } finally {
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  }
}
