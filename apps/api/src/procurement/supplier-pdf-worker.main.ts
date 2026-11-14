import { BadRequestException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {
  SupplierDocumentExtractionService,
  type SupplierPdfSandboxProvider,
  type SupplierNativeParseOptions,
  type SupplierPdfText,
} from './supplier-document-extraction.service';
import { SUPPLIER_EVIDENCE_MAX_FILE_BYTES } from './supplier-response-evidence.types';
import { performance } from 'node:perf_hooks';
import { LegacyWordError, parseLegacyWord } from '../common/legacy-word-native';

const PORT = Number(process.env.PORT ?? 3003);
const MAX_CONTAINER_MEMORY_BYTES = 512 * 1024 * 1024;
const MAX_CONTAINER_PIDS = 32;
const MAX_PENDING_REQUESTS = 4;

interface HardeningStatus {
  ok: boolean;
  memoryMaxBytes: number | null;
  swapMaxBytes: number | null;
  pidsMax: number | null;
  noNewPrivileges: boolean;
  capabilitiesDropped: boolean;
  nonRoot: boolean;
  readOnlyRoot: boolean;
  errors: string[];
}

const CONTAINER_SANDBOX: SupplierPdfSandboxProvider = {
  create() {
    return Promise.resolve({
      attach() {
        // The child inherits the worker container's cgroup. The worker health
        // gate proves that the container has the required memory/PID limits.
        return Promise.resolve();
      },
      didExceedMemory() {
        return Promise.resolve(false);
      },
      cleanup() {
        return Promise.resolve();
      },
    });
  },
};

const extractor = new SupplierDocumentExtractionService(
  undefined,
  CONTAINER_SANDBOX,
);

const queue: Array<{ run: () => void }> = [];
let activeRequest = false;
let pendingRequests = 0;

function finiteLimit(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function isRootReadOnly(mountInfo: string): boolean {
  return mountInfo.split(/\r?\n/).some((line) => {
    const beforeSeparator = line.split(' - ', 1)[0];
    if (!beforeSeparator) return false;
    const fields = beforeSeparator.split(' ');
    return fields[4] === '/' && fields[5]?.split(',').includes('ro');
  });
}

async function inspectHardening(): Promise<HardeningStatus> {
  const errors: string[] = [];
  let memoryMaxBytes: number | null = null;
  let swapMaxBytes: number | null = null;
  let pidsMax: number | null = null;
  let noNewPrivileges = false;
  let capabilitiesDropped = false;
  let readOnlyRoot = false;

  if (process.platform !== 'linux') errors.push('worker must run on Linux');
  const nonRoot = process.getuid?.() !== 0;
  if (!nonRoot) errors.push('worker must run as a non-root user');

  try {
    memoryMaxBytes = finiteLimit(
      await readFile('/sys/fs/cgroup/memory.max', 'utf8'),
    );
    if (
      memoryMaxBytes === null ||
      memoryMaxBytes > MAX_CONTAINER_MEMORY_BYTES
    ) {
      errors.push('memory.max must be finite and no greater than 512 MiB');
    }
  } catch {
    errors.push('cgroup-v2 memory.max is unavailable');
  }
  try {
    swapMaxBytes = finiteLimit(
      await readFile('/sys/fs/cgroup/memory.swap.max', 'utf8'),
    );
    if (swapMaxBytes !== 0) errors.push('memory.swap.max must be zero');
  } catch {
    errors.push('cgroup-v2 memory.swap.max is unavailable');
  }
  try {
    pidsMax = finiteLimit(await readFile('/sys/fs/cgroup/pids.max', 'utf8'));
    if (pidsMax === null || pidsMax > MAX_CONTAINER_PIDS) {
      errors.push('pids.max must be finite and no greater than 32');
    }
  } catch {
    errors.push('cgroup-v2 pids.max is unavailable');
  }
  try {
    const status = await readFile('/proc/self/status', 'utf8');
    noNewPrivileges = /^NoNewPrivs:\s+1$/m.test(status);
    capabilitiesDropped = /^CapEff:\s+0+$/m.test(status);
    if (!noNewPrivileges) errors.push('no_new_privileges is not active');
    if (!capabilitiesDropped) errors.push('effective capabilities remain');
  } catch {
    errors.push('process security status is unavailable');
  }
  try {
    readOnlyRoot = isRootReadOnly(
      await readFile('/proc/self/mountinfo', 'utf8'),
    );
    if (!readOnlyRoot) errors.push('container root filesystem is writable');
  } catch {
    errors.push('root filesystem mount status is unavailable');
  }

  return {
    ok: errors.length === 0,
    memoryMaxBytes,
    swapMaxBytes,
    pidsMax,
    noNewPrivileges,
    capabilitiesDropped,
    nonRoot,
    readOnlyRoot,
    errors,
  };
}

function authorized(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

function writeJson(
  response: ServerResponse,
  status: number,
  payload: Record<string, unknown>,
): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    'Content-Type': 'application/json; charset=utf-8',
  });
  response.end(body);
}

async function readBoundedBody(
  request: IncomingMessage,
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const cleanup = () => {
      request.removeListener('data', data);
      request.removeListener('end', end);
      request.removeListener('error', fail);
      signal.removeEventListener('abort', abort);
    };
    const fail = (error: Error) => {
      request.pause();
      cleanup();
      chunks.length = 0;
      reject(error);
    };
    const abort = () => {
      request.pause();
      fail(
        Object.assign(new Error('PDF body upload cancelled'), {
          code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
        }),
      );
    };
    const data = (rawChunk: Buffer | Uint8Array) => {
      const chunk = Buffer.isBuffer(rawChunk)
        ? rawChunk
        : Buffer.from(rawChunk as Uint8Array);
      bytes += chunk.length;
      if (bytes > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
        request.pause();
        fail(
          Object.assign(new Error('PDF byte limit exceeded'), {
            code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
          }),
        );
        return;
      }
      chunks.push(chunk);
    };
    const end = () => {
      cleanup();
      if (bytes === 0) {
        reject(
          Object.assign(new Error('PDF body is empty'), {
            code: 'PDF_INVALID',
          }),
        );
        return;
      }
      const body = Buffer.concat(chunks);
      chunks.length = 0;
      resolve(body);
    };
    request.on('data', data);
    request.once('end', end);
    request.once('error', fail);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function serialized<T>(
  task: (receivedWordBytes?: Buffer) => Promise<T>,
  signal: AbortSignal,
  wordRequest?: IncomingMessage,
): Promise<T> {
  if (pendingRequests >= MAX_PENDING_REQUESTS) {
    throw Object.assign(new Error('PDF worker queue is full'), {
      code: 'PDF_SANDBOX_UNAVAILABLE',
    });
  }
  if (signal.aborted)
    throw Object.assign(new Error('PDF preparation cancelled'), {
      code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
    });
  pendingRequests += 1;
  return new Promise<T>((resolve, reject) => {
    const job = {
      run: () => {
        signal.removeEventListener('abort', cancel);
        void (async () => {
          try {
            const received = reception ? await reception : undefined;
            if (received && 'error' in received) throw received.error;
            if (signal.aborted)
              throw Object.assign(new Error('PDF preparation cancelled'), {
                code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
              });
            resolve(await task(received?.bytes));
          } catch (error) {
            reject(error);
          } finally {
            pendingRequests -= 1;
            const next = queue.shift();
            if (next) next.run();
            else activeRequest = false;
          }
        })();
      },
    };
    const cancelQueued = (error: unknown) => {
      const index = queue.indexOf(job);
      if (index < 0) return;
      queue.splice(index, 1);
      pendingRequests -= 1;
      signal.removeEventListener('abort', cancel);
      reject(error);
    };
    const cancel = () => {
      cancelQueued(
        Object.assign(new Error('PDF queue wait cancelled'), {
          code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
        }),
      );
    };
    // Admission happened above. Receive Word bytes now, before a queued job
    // gets its conversion turn. Failed reception is always a fulfilled outcome
    // so rejecting a queued upload cannot create an unhandled promise rejection.
    const reception = wordRequest
      ? readBoundedBody(wordRequest, signal).then(
          (bytes) => ({ bytes }),
          (error: unknown) => {
            cancelQueued(error);
            return { error };
          },
        )
      : undefined;
    if (activeRequest) {
      queue.push(job);
      signal.addEventListener('abort', cancel, { once: true });
    } else {
      activeRequest = true;
      job.run();
    }
  });
}

async function parsePdf(
  mode: 'info' | 'text',
  bytes: Buffer,
  options: SupplierNativeParseOptions,
): Promise<SupplierPdfText> {
  const validation = await extractor.validateEvidence(
    'supplier-response.pdf',
    'application/pdf',
    bytes,
    options,
  );
  if (validation.manualReason) {
    throw Object.assign(
      new Error(`PDF requires manual handling: ${validation.manualReason}`),
      {
        code: validation.manualReason,
      },
    );
  }
  const total = validation.pageCount ?? 0;
  if (mode === 'info') return { total, text: '' };

  const extraction = await extractor.extractNative(validation, bytes, options);
  if (extraction.status === 'needs_manual') {
    throw Object.assign(new Error(extraction.failureDetail), {
      code: extraction.failureCode,
    });
  }
  if (extraction.status === 'needs_ocr') return { total, text: '' };
  return {
    total,
    text: extraction.text,
    ...(extraction.segments ? { segments: extraction.segments } : {}),
  };
}

function errorPayload(
  error: unknown,
  word = false,
): {
  status: number;
  code: string;
  message: string;
} {
  if (word) {
    const code = (error as { code?: unknown })?.code;
    const failure =
      error instanceof LegacyWordError
        ? error
        : new LegacyWordError(
            code === 'PDF_RESOURCE_LIMIT_EXCEEDED'
              ? 'WORD_RESOURCE_LIMIT_EXCEEDED'
              : code === 'PDF_INVALID'
                ? 'WORD_INVALID'
                : code === 'PDF_SANDBOX_UNAVAILABLE'
                  ? 'WORD_SANDBOX_UNAVAILABLE'
                  : 'WORD_UNSUPPORTED',
          );
    return {
      status: failure.code === 'WORD_SANDBOX_UNAVAILABLE' ? 503 : 422,
      code: failure.code,
      message: failure.message,
    };
  }
  if (error instanceof BadRequestException) {
    const body = error.getResponse();
    if (typeof body === 'object' && body !== null) {
      const shaped = body as { code?: unknown; message?: unknown };
      return {
        status: 422,
        code: typeof shaped.code === 'string' ? shaped.code : 'PDF_INVALID',
        message:
          typeof shaped.message === 'string'
            ? shaped.message
            : 'PDF validation failed',
      };
    }
  }
  const shaped = error as { code?: unknown; message?: unknown };
  const code =
    typeof shaped?.code === 'string' ? shaped.code : 'PDF_EXTRACTION_FAILED';
  return {
    status: code === 'PDF_SANDBOX_UNAVAILABLE' ? 503 : 422,
    code,
    message:
      typeof shaped?.message === 'string'
        ? shaped.message.slice(0, 300)
        : 'PDF extraction failed',
  };
}

async function main(): Promise<void> {
  const token = process.env.SUPPLIER_PDF_WORKER_TOKEN?.trim();
  if (!token || token.length < 32) {
    throw new Error(
      'SUPPLIER_PDF_WORKER_TOKEN must contain at least 32 characters',
    );
  }
  const startupHardening = await inspectHardening();
  if (!startupHardening.ok) {
    throw new Error(
      `PDF worker hardening failed: ${startupHardening.errors.join('; ')}`,
    );
  }

  const server = createServer((request, response) => {
    void (async () => {
      if (request.method === 'GET' && request.url === '/health') {
        const hardening = await inspectHardening();
        writeJson(response, hardening.ok ? 200 : 503, {
          status: hardening.ok ? 'ok' : 'unavailable',
          hardening,
        });
        return;
      }
      const url = new URL(request.url ?? '/', 'http://pdf-worker.invalid');
      const word = url.pathname === '/v1/word/parse';
      if (
        request.method !== 'POST' ||
        (!word && url.pathname !== '/v1/pdf/parse')
      ) {
        writeJson(response, 404, { ok: false, code: 'NOT_FOUND' });
        return;
      }
      if (!authorized(request, token)) {
        writeJson(response, 401, { ok: false, code: 'UNAUTHORIZED' });
        return;
      }
      if (
        request.headers['content-type']?.split(';', 1)[0] !==
        (word ? 'application/msword' : 'application/pdf')
      ) {
        writeJson(response, 415, {
          ok: false,
          code: 'CONTENT_TYPE_MISMATCH',
          message: word
            ? 'application/msword is required'
            : 'application/pdf is required',
        });
        return;
      }
      const mode = url.searchParams.get('mode');
      if (!word && mode !== 'info' && mode !== 'text') {
        writeJson(response, 400, {
          ok: false,
          code: 'INVALID_MODE',
          message: 'mode must be info or text',
        });
        return;
      }
      const budgetHeader =
        request.headers[word ? 'x-word-budget-ms' : 'x-pdf-budget-ms'];
      if (
        budgetHeader !== undefined &&
        (typeof budgetHeader !== 'string' ||
          !/^[1-9]\d{0,5}$/.test(budgetHeader) ||
          Number(budgetHeader) > 180_000)
      ) {
        writeJson(response, 400, {
          ok: false,
          code: 'INVALID_BUDGET',
          message: `${word ? 'X-Word' : 'X-Pdf'}-Budget-Ms must be an integer between 1 and 180000`,
        });
        return;
      }
      const controller = new AbortController();
      const started = performance.now();
      const wordBudget = Number(budgetHeader ?? 135_000);
      const abort = () => controller.abort();
      const close = () => {
        if (!response.writableEnded) abort();
      };
      request.once('aborted', abort);
      response.once('close', close);
      const timer =
        budgetHeader === undefined && !word
          ? undefined
          : setTimeout(abort, word ? wordBudget : Number(budgetHeader));
      timer?.unref();
      try {
        const hardening = await inspectHardening();
        if (!hardening.ok) {
          throw Object.assign(
            new Error('PDF worker runtime hardening is unavailable'),
            { code: 'PDF_SANDBOX_UNAVAILABLE' },
          );
        }
        const result = await serialized(
          async (receivedWordBytes) => {
            const bytes =
              receivedWordBytes ??
              (await readBoundedBody(request, controller.signal));
            if (word)
              return parseLegacyWord(bytes, {
                signal: controller.signal,
                remainingBudgetMs: wordBudget - (performance.now() - started),
              });
            return parsePdf(mode as 'info' | 'text', bytes, {
              signal: controller.signal,
            });
          },
          controller.signal,
          word ? request : undefined,
        );
        writeJson(response, 200, { ok: true, ...result });
      } catch (error) {
        const failure = errorPayload(error, word);
        writeJson(response, failure.status, {
          ok: false,
          code: failure.code,
          message: failure.message,
        });
      } finally {
        if (timer) clearTimeout(timer);
        request.removeListener('aborted', abort);
        response.removeListener('close', close);
        // A refused upload must not leave a paused request/socket consuming capacity.
        if (!request.complete && !request.destroyed)
          response.once('finish', () => request.destroy());
      }
    })().catch(() => {
      if (!response.headersSent) {
        writeJson(response, 500, {
          ok: false,
          code:
            request.url?.split('?', 1)[0] === '/v1/word/parse'
              ? 'WORD_UNSUPPORTED'
              : 'PDF_EXTRACTION_FAILED',
        });
      } else response.destroy();
    });
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 5_000;
  server.listen(PORT, '0.0.0.0', () => {
    process.stdout.write(
      `[pdf-worker] hardened worker ready on port ${PORT}\n`,
    );
  });
}

void main().catch((error) => {
  process.stderr.write(
    `[pdf-worker] startup failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
