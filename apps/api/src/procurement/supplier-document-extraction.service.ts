import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';
import { createInflateRaw } from 'node:zlib';
import * as ExcelJS from 'exceljs';
import sharp from 'sharp';
import { admitBoundedXlsx } from '../common/bounded-xlsx-admission';
import { assertSupplierEvidenceNameAndMime } from '../common/upload-safety';
import {
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_IMAGE_PIXELS,
  SUPPLIER_EVIDENCE_MAX_PDF_PAGES,
  SUPPLIER_EVIDENCE_MAX_TEXT_CHARS,
  type SupplierEvidenceFormat,
  type SupplierEvidenceEnvelopeValidation,
  type SupplierEvidenceValidation,
} from './supplier-response-evidence.types';

const EXTRACTOR_VERSION = 'supplier-document-native-v1';
const MAX_XLSX_ENTRIES = 2_000;
const MAX_XLSX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_XLSX_COMPRESSION_RATIO = 100;
const MAX_XLSX_CELLS = 200_000;
const MAX_PDF_TEXT_ITEMS = 200_000;
const PDF_EXTRACTION_TIMEOUT_MS = 15_000;
export const SUPPLIER_PDF_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_PDF_CHILD_STDERR_BYTES = 64 * 1024;
const MAX_PDF_CHILD_MEMORY_BYTES = 384 * 1024 * 1024;
const MAX_CONCURRENT_PDF_WORKERS = 2;
const PDFJS_MODULE_URL = pathToFileURL(
  createRequire(require.resolve('pdf-parse')).resolve(
    'pdfjs-dist/legacy/build/pdf.mjs',
  ),
).href;

const PDF_TEXT_EXTRACTOR_SCRIPT = String.raw`
const resourceError = (message) => Object.assign(new Error(message), {
  code: 'PDF_RESOURCE_LIMIT_EXCEEDED',
});
const pageLimitError = () => Object.assign(new Error('PDF page limit exceeded'), {
  code: 'PDF_PAGE_LIMIT_EXCEEDED',
});

(async () => {
  const [
    mode,
    pdfjsUrl,
    maxPagesValue,
    maxCharsValue,
    maxItemsValue,
    maxBytesValue,
  ] = process.argv.slice(1);
  const maxPages = Number(maxPagesValue);
  const maxChars = Number(maxCharsValue);
  const maxItems = Number(maxItemsValue);
  const maxBytes = Number(maxBytesValue);
  const chunks = [];
  let inputBytes = 0;
  for await (const chunk of process.stdin) {
    inputBytes += chunk.length;
    if (inputBytes > maxBytes) throw resourceError('PDF byte limit exceeded');
    chunks.push(chunk);
  }

  const pdfjs = await import(pdfjsUrl);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(Buffer.concat(chunks)),
    stopAtErrors: true,
    maxImageSize: 20_000_000,
    isEvalSupported: false,
    useWasm: false,
    disableFontFace: true,
    enableXfa: false,
  });
  let document;
  try {
    document = await loadingTask.promise;
    if (document.numPages > maxPages) {
      throw pageLimitError();
    }
    if (mode === 'info') {
      process.stdout.write(
        JSON.stringify({ ok: true, total: document.numPages, text: '' }),
      );
      return;
    }
    if (mode !== 'text') throw new Error('Unsupported PDF parser mode');
    const pages = [];
    const segments = [];
    let textCharacters = 0;
    let textItems = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const reader = page
        .streamTextContent({
          includeMarkedContent: false,
          disableNormalization: false,
        })
        .getReader();
      const parts = [];
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const item of chunk.value.items) {
            textItems += 1;
            if (textItems > maxItems) {
              throw resourceError('PDF text item limit exceeded');
            }
            if (!item || typeof item.str !== 'string') continue;
            const separator = item.hasEOL ? '\n' : ' ';
            textCharacters += item.str.length + separator.length;
            if (textCharacters > maxChars) {
              throw resourceError('PDF text character limit exceeded');
            }
            parts.push(item.str, separator);
          }
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        page.cleanup();
      }
      const pageText = parts.join('').trimEnd();
      const start = pages.reduce((length, value) => length + value.length + 1, 0);
      segments.push({ start, end: start + pageText.length, page: pageNumber, kind: 'literal' });
      pages.push(pageText);
    }
    process.stdout.write(
      JSON.stringify({ ok: true, total: document.numPages, text: pages.join('\n'), segments }),
    );
  } finally {
    if (document) await document.destroy().catch(() => undefined);
    else await loadingTask.destroy().catch(() => undefined);
  }
})().catch((error) => {
  process.stdout.write(
    JSON.stringify({
      ok: false,
      kind: error && error.code === 'PDF_RESOURCE_LIMIT_EXCEEDED'
        ? 'resource'
        : error && error.code === 'PDF_PAGE_LIMIT_EXCEEDED'
          ? 'page_limit'
          : 'parse',
      message: error instanceof Error ? error.message : String(error),
    }),
  );
});
`;

export class PdfResourceLimitError extends Error {}
export class PdfSandboxUnavailableError extends Error {}
export class PdfPageLimitError extends Error {}

export const SUPPLIER_PDF_PARSER = Symbol('SUPPLIER_PDF_PARSER');

export interface SupplierPdfSandboxLease {
  attach(pid: number): Promise<void>;
  didExceedMemory(): Promise<boolean>;
  cleanup(): Promise<void>;
}

export interface SupplierPdfSandboxProvider {
  create(): Promise<SupplierPdfSandboxLease | null>;
}

export interface SupplierPdfCgroupIo {
  readText(path: string): Promise<string>;
  makeDirectory(path: string): Promise<void>;
  writeText(path: string, value: string): Promise<void>;
  removeDirectory(path: string): Promise<void>;
}

export type SupplierPdfChildSpawner = (
  command: string,
  args: string[],
  options: {
    stdio: ['pipe', 'pipe', 'pipe'];
    windowsHide: boolean;
  },
) => ChildProcessWithoutNullStreams;

type PdfManualReason =
  | NonNullable<SupplierEvidenceValidation['manualReason']>
  | 'PDF_SANDBOX_UNAVAILABLE'
  | 'PDF_RESOURCE_LIMIT_EXCEEDED';

class PdfWorkerSemaphore {
  private active = 0;
  private readonly waiters: Array<{ grant: () => void; cancel: () => void }> =
    [];

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted)
      throw new PdfResourceLimitError('PDF preparation cancelled');
    if (this.active >= MAX_CONCURRENT_PDF_WORKERS) {
      await new Promise<void>((resolve, reject) => {
        const waiter = {
          grant: () => {
            signal?.removeEventListener('abort', waiter.cancel);
            resolve();
          },
          cancel: () => {
            const index = this.waiters.indexOf(waiter);
            if (index >= 0) this.waiters.splice(index, 1);
            reject(new PdfResourceLimitError('PDF queue wait cancelled'));
          },
        };
        this.waiters.push(waiter);
        signal?.addEventListener('abort', waiter.cancel, { once: true });
      });
    } else {
      this.active += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const waiter = this.waiters.shift();
      if (waiter) waiter.grant();
      else this.active -= 1;
    };
  }
}

const NODE_CGROUP_IO: SupplierPdfCgroupIo = {
  readText: (path) => readFile(path, 'utf8'),
  makeDirectory: (path) => mkdir(path),
  writeText: (path, value) => writeFile(path, value),
  removeDirectory: (path) => rmdir(path),
};

export class LinuxCgroupPdfSandboxProvider implements SupplierPdfSandboxProvider {
  constructor(
    private readonly options: {
      platform?: NodeJS.Platform;
      root?: string;
      swapsPath?: string;
      io?: SupplierPdfCgroupIo;
    } = {},
  ) {}

  async create(): Promise<SupplierPdfSandboxLease | null> {
    if ((this.options.platform ?? process.platform) !== 'linux') return null;
    const root =
      this.options.root ??
      process.env.SUPPLIER_PDF_CGROUP_ROOT?.trim() ??
      '/sys/fs/cgroup';
    const io = this.options.io ?? NODE_CGROUP_IO;
    try {
      const controllers = await io.readText(join(root, 'cgroup.controllers'));
      if (!controllers.split(/\s+/).includes('memory')) return null;
      const directory = join(
        root,
        `toplegen-pdf-${process.pid}-${randomUUID()}`,
      );
      await io.makeDirectory(directory);
      try {
        await io.writeText(
          join(directory, 'memory.max'),
          String(MAX_PDF_CHILD_MEMORY_BYTES),
        );
        try {
          await io.writeText(join(directory, 'memory.swap.max'), '0');
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
            !(await this.hasNoActiveSwap(io))
          ) {
            throw error;
          }
        }
        await io.writeText(join(directory, 'pids.max'), '32');
        return new LinuxCgroupPdfSandboxLease(directory, io);
      } catch {
        await io.removeDirectory(directory).catch(() => undefined);
        return null;
      }
    } catch {
      return null;
    }
  }

  private async hasNoActiveSwap(io: SupplierPdfCgroupIo): Promise<boolean> {
    try {
      const lines = (await io.readText(this.options.swapsPath ?? '/proc/swaps'))
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length !== 1) return false;
      const header = lines[0]!.split(/\s+/);
      return (
        header[0] === 'Filename' &&
        header.includes('Type') &&
        header.includes('Size') &&
        header.includes('Used')
      );
    } catch {
      return false;
    }
  }
}

class LinuxCgroupPdfSandboxLease implements SupplierPdfSandboxLease {
  constructor(
    private readonly directory: string,
    private readonly io: SupplierPdfCgroupIo,
  ) {}

  async attach(pid: number): Promise<void> {
    await this.io.writeText(join(this.directory, 'cgroup.procs'), String(pid));
  }

  async didExceedMemory(): Promise<boolean> {
    try {
      const events = await this.io.readText(
        join(this.directory, 'memory.events'),
      );
      return events
        .split(/\r?\n/)
        .some((line) => /^(oom|oom_kill)\s+[1-9]\d*$/.test(line));
    } catch {
      return false;
    }
  }

  async cleanup(): Promise<void> {
    await this.io.removeDirectory(this.directory).catch(() => undefined);
  }
}

const DEFAULT_PDF_SANDBOX = new LinuxCgroupPdfSandboxProvider();
const PDF_WORKER_SEMAPHORE = new PdfWorkerSemaphore();

/** Half-open UTF-16 offsets into the exact returned native text. */
export interface NativeTextSegment {
  start: number;
  end: number;
  kind: 'literal' | 'formula' | 'scaffold';
  page?: number;
  sheet?: string;
  row?: number;
  cell?: string;
  valueType?: string;
}

export interface SupplierNativeParseOptions {
  remainingBudgetMs?: number;
  signal?: AbortSignal;
}

export interface SupplierPdfText {
  total: number;
  text: string;
  segments?: NativeTextSegment[];
}

export type NativeExtractionResult =
  | {
      status: 'succeeded';
      method: 'native_txt' | 'native_csv' | 'native_xlsx' | 'native_pdf_text';
      version: string;
      text: string;
      segments?: NativeTextSegment[];
      pageMetadata?: Record<string, unknown>;
      segmentMetadata?: Record<string, unknown>;
    }
  | {
      status: 'needs_ocr';
      method: 'openai_ocr';
      version: string;
      pageMetadata?: Record<string, unknown>;
    }
  | {
      status: 'needs_manual';
      method: string;
      version: string;
      failureCode: string;
      failureDetail: string;
    };

export interface SupplierPdfParser {
  getInfo(
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<{ total: number }>;
  getText(
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierPdfText>;
}

@Injectable()
export class SupplierDocumentExtractionService {
  constructor(
    @Optional()
    @Inject(SUPPLIER_PDF_PARSER)
    private readonly pdfParser?: SupplierPdfParser,
    @Optional()
    private readonly pdfSandboxProvider?: SupplierPdfSandboxProvider,
    @Optional()
    private readonly pdfExtractionTimeoutMs = PDF_EXTRACTION_TIMEOUT_MS,
    @Optional()
    private readonly pdfChildSpawner: SupplierPdfChildSpawner = spawn,
  ) {}

  async validateEvidence(
    fileName: string,
    declaredMimeType: string,
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierEvidenceValidation> {
    const envelope = this.validateEvidenceEnvelope(
      fileName,
      declaredMimeType,
      buffer,
    );
    return this.validateCleanEvidence(envelope, buffer, options);
  }

  validateEvidenceEnvelope(
    fileName: string,
    declaredMimeType: string,
    buffer: Buffer,
  ): SupplierEvidenceEnvelopeValidation {
    assertSupplierEvidenceNameAndMime({
      originalname: fileName,
      mimetype: declaredMimeType,
    });
    if (
      buffer.length === 0 ||
      buffer.length > SUPPLIER_EVIDENCE_MAX_FILE_BYTES
    ) {
      throw this.invalid(
        buffer.length === 0 ? 'EMPTY_FILE' : 'FILE_SIZE_LIMIT_EXCEEDED',
        `Supplier evidence must be between 1 and ${SUPPLIER_EVIDENCE_MAX_FILE_BYTES} bytes`,
      );
    }

    const format = this.formatFromFileName(fileName);
    const detectedMimeType = this.assertMagic(format, buffer);
    const expectedMime = this.mimeForFormat(format);
    if (
      detectedMimeType !== expectedMime ||
      declaredMimeType.toLowerCase() !== expectedMime
    ) {
      throw this.invalid(
        'CONTENT_TYPE_MISMATCH',
        'File extension, declared MIME and detected bytes must agree',
      );
    }

    return {
      format,
      detectedMimeType,
      byteSize: buffer.length,
      byteHash: createHash('sha256').update(buffer).digest('hex'),
    };
  }

  async validateCleanEvidence(
    envelope: SupplierEvidenceEnvelopeValidation,
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierEvidenceValidation> {
    if (
      envelope.byteSize !== buffer.length ||
      envelope.byteHash !== createHash('sha256').update(buffer).digest('hex')
    ) {
      throw this.invalid(
        'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION',
        'Supplier evidence bytes changed after malware scanning',
      );
    }
    const validation: SupplierEvidenceValidation = {
      ...envelope,
      securityStatus: 'structurally_validated',
    };
    const format = envelope.format;

    if (format === 'png' || format === 'jpeg' || format === 'webp') {
      const image = this.readImageDimensions(format, buffer);
      if (image.pixels > SUPPLIER_EVIDENCE_MAX_IMAGE_PIXELS) {
        throw this.invalid(
          'IMAGE_PIXEL_LIMIT_EXCEEDED',
          `Decoded image exceeds ${SUPPLIER_EVIDENCE_MAX_IMAGE_PIXELS} pixels`,
        );
      }
      await this.assertFullyDecodableImage(format, buffer, image);
      validation.image = image;
    } else if (format === 'xlsx') {
      await this.assertSafeXlsxArchive(buffer);
    } else if (format === 'txt' || format === 'csv') {
      this.decodeUtf8(buffer);
    } else if (format === 'pdf') {
      if (this.looksEncryptedPdf(buffer)) {
        validation.manualReason = 'PDF_ENCRYPTED';
      } else {
        try {
          const info = await this.pdfInfo(buffer, options);
          validation.pageCount = info.total;
          if (info.total > SUPPLIER_EVIDENCE_MAX_PDF_PAGES) {
            validation.manualReason = 'PDF_PAGE_LIMIT_EXCEEDED';
          }
        } catch (error) {
          if (error instanceof PdfSandboxUnavailableError) {
            this.setPdfManualReason(validation, 'PDF_SANDBOX_UNAVAILABLE');
          } else if (error instanceof PdfPageLimitError) {
            this.setPdfManualReason(validation, 'PDF_PAGE_LIMIT_EXCEEDED');
          } else if (error instanceof PdfResourceLimitError) {
            this.setPdfManualReason(validation, 'PDF_RESOURCE_LIMIT_EXCEEDED');
          } else if (this.isPasswordError(error)) {
            validation.manualReason = 'PDF_ENCRYPTED';
          } else {
            throw this.invalid(
              'PDF_INVALID',
              `PDF structure could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }
    return validation;
  }

  async extractNative(
    validation: SupplierEvidenceValidation,
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<NativeExtractionResult> {
    if (validation.manualReason) {
      return {
        status: 'needs_manual',
        method: 'native_pdf_text',
        version: EXTRACTOR_VERSION,
        failureCode: validation.manualReason,
        failureDetail: this.pdfManualReasonDetail(validation.manualReason),
      };
    }
    if (
      validation.format === 'png' ||
      validation.format === 'jpeg' ||
      validation.format === 'webp'
    ) {
      return {
        status: 'needs_ocr',
        method: 'openai_ocr',
        version: EXTRACTOR_VERSION,
        pageMetadata: { image: validation.image },
      };
    }
    if (validation.format === 'txt' || validation.format === 'csv') {
      const text = this.decodeUtf8(buffer);
      return this.boundedText(
        text,
        validation.format === 'csv' ? 'native_csv' : 'native_txt',
        { encoding: 'utf-8', bytes: buffer.length },
      );
    }
    if (validation.format === 'xlsx') {
      return this.extractXlsx(buffer);
    }
    return this.extractPdf(buffer, validation.pageCount, options);
  }

  private async extractPdf(
    buffer: Buffer,
    pageCount?: number,
    options?: SupplierNativeParseOptions,
  ): Promise<NativeExtractionResult> {
    try {
      const result = await this.pdfText(buffer, options);
      const text = result.text?.trim() ?? '';
      const trimStart = result.text.length - result.text.trimStart().length;
      const segments = result.segments
        ?.map((segment) => ({
          ...segment,
          start: Math.max(0, segment.start - trimStart),
          end: Math.min(text.length, segment.end - trimStart),
        }))
        .filter((segment) => segment.end > segment.start);
      const meaningfulCharacters = text.replace(/[^\p{L}\p{N}]/gu, '').length;
      if (meaningfulCharacters < 20) {
        return {
          status: 'needs_ocr',
          method: 'openai_ocr',
          version: EXTRACTOR_VERSION,
          pageMetadata: {
            pageCount: result.total || pageCount || null,
            meaningfulCharacters,
          },
        };
      }
      return this.boundedText(text, 'native_pdf_text', {
        pageCount: result.total || pageCount || null,
        meaningfulCharacters,
        ...(segments ? { segments } : {}),
      });
    } catch (error) {
      if (error instanceof PdfSandboxUnavailableError) {
        return {
          status: 'needs_manual',
          method: 'native_pdf_text',
          version: EXTRACTOR_VERSION,
          failureCode: 'PDF_SANDBOX_UNAVAILABLE',
          failureDetail: this.pdfManualReasonDetail('PDF_SANDBOX_UNAVAILABLE'),
        };
      }
      if (error instanceof PdfPageLimitError) {
        return {
          status: 'needs_manual',
          method: 'native_pdf_text',
          version: EXTRACTOR_VERSION,
          failureCode: 'PDF_PAGE_LIMIT_EXCEEDED',
          failureDetail: this.pdfManualReasonDetail('PDF_PAGE_LIMIT_EXCEEDED'),
        };
      }
      if (error instanceof PdfResourceLimitError) {
        return {
          status: 'needs_manual',
          method: 'native_pdf_text',
          version: EXTRACTOR_VERSION,
          failureCode: 'PDF_RESOURCE_LIMIT_EXCEEDED',
          failureDetail:
            'PDF extraction exceeded bounded text, item, memory, output, or time limits',
        };
      }
      if (this.isPasswordError(error)) {
        return {
          status: 'needs_manual',
          method: 'native_pdf_text',
          version: EXTRACTOR_VERSION,
          failureCode: 'PDF_ENCRYPTED',
          failureDetail: 'Password-protected PDFs require manual transcription',
        };
      }
      return {
        status: 'needs_manual',
        method: 'native_pdf_text',
        version: EXTRACTOR_VERSION,
        failureCode: 'PDF_EXTRACTION_FAILED',
        failureDetail: 'PDF text layer could not be extracted safely',
      };
    }
  }

  private async extractXlsx(buffer: Buffer): Promise<NativeExtractionResult> {
    try {
      await admitBoundedXlsx(
        buffer,
        {
          uploadBytes: SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
          rows: MAX_XLSX_CELLS,
          columns: 16_384,
          cells: MAX_XLSX_CELLS,
          zipEntries: MAX_XLSX_ENTRIES,
          expandedBytes: MAX_XLSX_UNCOMPRESSED_BYTES,
          expansionRatio: MAX_XLSX_COMPRESSION_RATIO,
        },
        (message) => this.invalid('XLSX_RESOURCE_LIMIT_EXCEEDED', message),
      );
      const workbook = new ExcelJS.Workbook();
      // ExcelJS declares its input as an ArrayBuffer while Node's Buffer may be
      // backed by SharedArrayBuffer under newer @types/node. Copy the verified
      // bytes into an owned ArrayBuffer so the type and parser input are exact.
      const workbookBytes = new ArrayBuffer(buffer.byteLength);
      new Uint8Array(workbookBytes).set(buffer);
      await workbook.xlsx.load(workbookBytes);
      const lines: string[] = [];
      const segments: NativeTextSegment[] = [];
      let offset = 0;
      const sheets: Array<{ name: string; rows: number }> = [];
      const formulas: Array<{
        sheet: string;
        cell: string;
        formula: string;
        cachedResult: string;
        cachedResultType: string;
      }> = [];
      let cellCount = 0;
      const assertTextBudget = (end: number): void => {
        if (end > SUPPLIER_EVIDENCE_MAX_TEXT_CHARS)
          throw this.invalid(
            'EXTRACTED_TEXT_LIMIT_EXCEEDED',
            `Extracted text exceeds ${SUPPLIER_EVIDENCE_MAX_TEXT_CHARS} characters; output was not truncated`,
          );
      };
      workbook.eachSheet((sheet) => {
        let rows = 0;
        assertTextBudget(offset + sheet.name.length + '[Sheet: ]'.length);
        lines.push(`[Sheet: ${sheet.name}]`);
        segments.push({
          start: offset,
          end: offset + lines[lines.length - 1]!.length,
          kind: 'scaffold',
        });
        offset += lines[lines.length - 1]!.length + 1;
        sheet.eachRow((row) => {
          rows += 1;
          const values: string[] = [];
          let lineLength = 0;
          let previousColumn = 0;
          // includeEmpty creates a Cell object for every gap up to XFD. Iterate
          // existing values and preserve those gaps only as bounded separators.
          row.eachCell((cell, column) => {
            cellCount += 1;
            if (cellCount > MAX_XLSX_CELLS)
              throw this.invalid(
                'XLSX_CELL_LIMIT_EXCEEDED',
                `Workbook exceeds ${MAX_XLSX_CELLS} cells`,
              );
            const rendered = this.safeCellValue(
              cell.value,
              sheet.name,
              cell.address,
            );
            const separators = column - (previousColumn || 1);
            assertTextBudget(
              offset + lineLength + separators + rendered.text.length,
            );
            const start = offset + lineLength + separators;
            values.push('\t'.repeat(separators), rendered.text);
            lineLength += separators + rendered.text.length;
            previousColumn = column;
            if (rendered.text.length)
              segments.push({
                start,
                end: start + rendered.text.length,
                sheet: sheet.name,
                row: row.number,
                cell: cell.address,
                kind: rendered.formula ? 'formula' : 'literal',
                valueType: rendered.formula
                  ? rendered.formula.cachedResultType
                  : typeof cell.value,
              });
            if (rendered.formula) formulas.push(rendered.formula);
          });
          // Styled empty cells at the row's end also contributed separators in
          // the existing supplier text contract; preserve them without getCell.
          const trailingSeparators = row.cellCount - previousColumn;
          assertTextBudget(offset + lineLength + trailingSeparators);
          values.push('\t'.repeat(trailingSeparators));
          const line = values.join('');
          lines.push(line);
          offset += line.length + 1;
        });
        sheets.push({ name: sheet.name, rows });
      });
      return this.boundedText(lines.join('\n'), 'native_xlsx', {
        sheets,
        cellCount,
        formulas,
        segments,
      });
    } catch (error) {
      const response =
        error instanceof BadRequestException ? error.getResponse() : null;
      const limitCode =
        typeof response === 'object' && response !== null && 'code' in response
          ? response.code
          : null;
      return {
        status: 'needs_manual',
        method: 'native_xlsx',
        version: EXTRACTOR_VERSION,
        failureCode:
          limitCode === 'XLSX_CELL_LIMIT_EXCEEDED' ||
          limitCode === 'EXTRACTED_TEXT_LIMIT_EXCEEDED'
            ? limitCode
            : error instanceof BadRequestException
              ? 'XLSX_RESOURCE_LIMIT_EXCEEDED'
              : 'XLSX_EXTRACTION_FAILED',
        failureDetail: `Workbook could not be extracted safely: ${this.errorMessage(error)}`,
      };
    }
  }

  private safeCellValue(
    value: ExcelJS.CellValue,
    sheet: string,
    cell: string,
  ): {
    text: string;
    formula?: {
      sheet: string;
      cell: string;
      formula: string;
      cachedResult: string;
      cachedResultType: string;
    };
  } {
    if (value === null || value === undefined) return { text: '' };
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      return { text: String(value) };
    }
    if (value instanceof Date) return { text: value.toISOString() };
    if ('formula' in value || 'sharedFormula' in value) {
      const formula =
        'formula' in value &&
        typeof value.formula === 'string' &&
        value.formula.trim().length > 0
          ? value.formula
          : 'sharedFormula' in value &&
              typeof value.sharedFormula === 'string' &&
              value.sharedFormula.trim().length > 0
            ? `shared formula from ${value.sharedFormula}`
            : undefined;
      if (!formula) return { text: '' };
      const cachedResult = this.safeFormulaResult(value.result);
      return {
        text: `[formula ${sheet}!${cell}: ${formula}; cached=${cachedResult}]`,
        formula: {
          sheet,
          cell,
          formula,
          cachedResult,
          cachedResultType:
            value.result instanceof Date
              ? 'date'
              : value.result === null || value.result === undefined
                ? 'unavailable'
                : typeof value.result,
        },
      };
    }
    if ('richText' in value)
      return { text: value.richText.map((part) => part.text).join('') };
    if ('text' in value) return { text: value.text };
    if ('error' in value) return { text: `[${value.error}]` };
    return { text: '' };
  }

  private safeFormulaResult(result: unknown): string {
    if (result === null || result === undefined) return 'unavailable';
    if (
      typeof result === 'string' ||
      typeof result === 'number' ||
      typeof result === 'boolean'
    )
      return String(result);
    if (result instanceof Date) return result.toISOString();
    if (typeof result === 'object' && 'error' in result) {
      const error = (result as Record<string, unknown>).error;
      return typeof error === 'string' ? `[${error}]` : 'unavailable';
    }
    return 'unavailable';
  }

  private boundedText(
    text: string,
    method: 'native_txt' | 'native_csv' | 'native_xlsx' | 'native_pdf_text',
    metadata: Record<string, unknown>,
  ): NativeExtractionResult {
    if (text.length > SUPPLIER_EVIDENCE_MAX_TEXT_CHARS) {
      return {
        status: 'needs_manual',
        method,
        version: EXTRACTOR_VERSION,
        failureCode: 'EXTRACTED_TEXT_LIMIT_EXCEEDED',
        failureDetail: `Extracted text exceeds ${SUPPLIER_EVIDENCE_MAX_TEXT_CHARS} characters; output was not truncated`,
      };
    }
    if (text.trim().length === 0) {
      return {
        status: 'needs_manual',
        method,
        version: EXTRACTOR_VERSION,
        failureCode: 'EMPTY_EXTRACTION',
        failureDetail: 'No reviewable text was extracted',
      };
    }
    return {
      status: 'succeeded',
      method,
      version: EXTRACTOR_VERSION,
      text,
      ...(Array.isArray(metadata.segments)
        ? { segments: metadata.segments as NativeTextSegment[] }
        : {}),
      segmentMetadata: metadata,
    };
  }

  private decodeUtf8(buffer: Buffer): string {
    if (buffer.includes(0)) {
      throw this.invalid(
        'TEXT_BINARY_CONTENT',
        'Text evidence contains binary NUL bytes',
      );
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw this.invalid(
        'TEXT_INVALID_UTF8',
        'TXT/CSV evidence must be strict UTF-8',
      );
    }
  }

  private assertMagic(format: SupplierEvidenceFormat, buffer: Buffer): string {
    const valid =
      (format === 'pdf' &&
        buffer.subarray(0, 5).toString('ascii') === '%PDF-') ||
      (format === 'xlsx' &&
        buffer.length >= 4 &&
        buffer.readUInt32LE(0) === 0x04034b50) ||
      (format === 'png' &&
        buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) ||
      (format === 'jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8) ||
      (format === 'webp' &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP') ||
      format === 'txt' ||
      format === 'csv';
    if (!valid)
      throw this.invalid(
        'FILE_MAGIC_MISMATCH',
        'File bytes do not match the allowed format',
      );
    return this.mimeForFormat(format);
  }

  private readImageDimensions(
    format: 'png' | 'jpeg' | 'webp',
    buffer: Buffer,
  ): { width: number; height: number; pixels: number } {
    let width = 0;
    let height = 0;
    if (format === 'png' && buffer.length >= 24) {
      width = buffer.readUInt32BE(16);
      height = buffer.readUInt32BE(20);
    } else if (format === 'jpeg') {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buffer[offset + 1] ?? 0;
        if (
          [
            0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
            0xce, 0xcf,
          ].includes(marker)
        ) {
          height = buffer.readUInt16BE(offset + 5);
          width = buffer.readUInt16BE(offset + 7);
          break;
        }
        const length = buffer.readUInt16BE(offset + 2);
        if (length < 2) break;
        offset += length + 2;
      }
    } else if (format === 'webp' && buffer.length >= 30) {
      const chunk = buffer.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') {
        width = 1 + buffer.readUIntLE(24, 3);
        height = 1 + buffer.readUIntLE(27, 3);
      } else if (chunk === 'VP8L' && buffer.length >= 25) {
        const bits = buffer.readUInt32LE(21);
        width = (bits & 0x3fff) + 1;
        height = ((bits >> 14) & 0x3fff) + 1;
      } else if (chunk === 'VP8 ' && buffer.length >= 30) {
        width = buffer.readUInt16LE(26) & 0x3fff;
        height = buffer.readUInt16LE(28) & 0x3fff;
      }
    }
    if (width <= 0 || height <= 0) {
      throw this.invalid(
        'IMAGE_DECODE_FAILED',
        'Image dimensions could not be decoded',
      );
    }
    return { width, height, pixels: width * height };
  }

  private async assertSafeXlsxArchive(buffer: Buffer): Promise<void> {
    const eocd = this.findSignatureBackwards(buffer, 0x06054b50);
    if (eocd < 0 || eocd + 22 > buffer.length) {
      throw this.invalid(
        'XLSX_INVALID_ZIP',
        'XLSX central directory is missing',
      );
    }
    const entryCount = buffer.readUInt16LE(eocd + 10);
    const centralSize = buffer.readUInt32LE(eocd + 12);
    const centralOffset = buffer.readUInt32LE(eocd + 16);
    if (
      entryCount === 0 ||
      entryCount > MAX_XLSX_ENTRIES ||
      centralOffset + centralSize > buffer.length
    ) {
      throw this.invalid(
        'XLSX_ZIP_LIMIT_EXCEEDED',
        'XLSX archive entry limits are invalid',
      );
    }
    let offset = centralOffset;
    let totalCompressed = 0;
    let totalUncompressed = 0;
    const names = new Set<string>();
    const entries: Array<{
      name: string;
      method: number;
      compressedSize: number;
      declaredUncompressedSize: number;
      localOffset: number;
    }> = [];
    for (let index = 0; index < entryCount; index += 1) {
      if (
        offset + 46 > buffer.length ||
        buffer.readUInt32LE(offset) !== 0x02014b50
      ) {
        throw this.invalid(
          'XLSX_INVALID_ZIP',
          'XLSX central directory is malformed',
        );
      }
      const flags = buffer.readUInt16LE(offset + 8);
      const method = buffer.readUInt16LE(offset + 10);
      const compressed = buffer.readUInt32LE(offset + 20);
      const uncompressed = buffer.readUInt32LE(offset + 24);
      const nameLength = buffer.readUInt16LE(offset + 28);
      const extraLength = buffer.readUInt16LE(offset + 30);
      const commentLength = buffer.readUInt16LE(offset + 32);
      const localOffset = buffer.readUInt32LE(offset + 42);
      if ((flags & 0x1) !== 0)
        throw this.invalid(
          'XLSX_ENCRYPTED_ENTRY',
          'Encrypted XLSX entries are not supported',
        );
      const name = buffer
        .subarray(offset + 46, offset + 46 + nameLength)
        .toString('utf8')
        .replace(/\\/g, '/');
      names.add(name);
      const lowered = name.toLowerCase();
      if (
        lowered.includes('vbaproject.bin') ||
        lowered.startsWith('xl/externallinks/')
      ) {
        throw this.invalid(
          'XLSX_ACTIVE_CONTENT',
          'Macros and external workbook links are not allowed',
        );
      }
      totalCompressed += compressed;
      totalUncompressed += uncompressed;
      entries.push({
        name,
        method,
        compressedSize: compressed,
        declaredUncompressedSize: uncompressed,
        localOffset,
      });
      offset += 46 + nameLength + extraLength + commentLength;
    }
    if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) {
      throw this.invalid(
        'XLSX_STRUCTURE_MISSING',
        'ZIP is not a valid XLSX workbook',
      );
    }
    if (
      totalUncompressed > MAX_XLSX_UNCOMPRESSED_BYTES ||
      (totalCompressed > 0 &&
        totalUncompressed / totalCompressed > MAX_XLSX_COMPRESSION_RATIO)
    ) {
      throw this.invalid(
        'XLSX_ZIP_BOMB_RISK',
        'XLSX decompression limits were exceeded',
      );
    }
    let actualTotal = 0;
    let actualCompressedTotal = 0;
    for (const entry of entries) {
      const actualSize = await this.countActualZipEntryBytes(
        buffer,
        entry,
        MAX_XLSX_UNCOMPRESSED_BYTES - actualTotal,
      );
      actualTotal += actualSize;
      actualCompressedTotal += entry.compressedSize;
      if (
        actualSize !== entry.declaredUncompressedSize ||
        actualTotal > MAX_XLSX_UNCOMPRESSED_BYTES ||
        (actualCompressedTotal > 0 &&
          actualTotal / actualCompressedTotal > MAX_XLSX_COMPRESSION_RATIO)
      ) {
        throw this.invalid(
          'XLSX_ZIP_BOMB_RISK',
          'XLSX actual decompression does not match bounded archive metadata',
        );
      }
    }
  }

  private async countActualZipEntryBytes(
    buffer: Buffer,
    entry: {
      name: string;
      method: number;
      compressedSize: number;
      localOffset: number;
    },
    remainingBytes: number,
  ): Promise<number> {
    const offset = entry.localOffset;
    if (
      offset < 0 ||
      offset + 30 > buffer.length ||
      buffer.readUInt32LE(offset) !== 0x04034b50
    ) {
      throw this.invalid(
        'XLSX_INVALID_ZIP',
        `Invalid local header for ${entry.name}`,
      );
    }
    const localNameLength = buffer.readUInt16LE(offset + 26);
    const localExtraLength = buffer.readUInt16LE(offset + 28);
    const dataOffset = offset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + entry.compressedSize;
    if (dataEnd > buffer.length) {
      throw this.invalid(
        'XLSX_INVALID_ZIP',
        `Truncated XLSX entry ${entry.name}`,
      );
    }
    if (entry.method === 0) {
      if (entry.compressedSize > remainingBytes) {
        throw this.invalid(
          'XLSX_ZIP_BOMB_RISK',
          'XLSX actual output exceeds 100MB',
        );
      }
      return entry.compressedSize;
    }
    if (entry.method !== 8) {
      throw this.invalid(
        'XLSX_INVALID_ZIP',
        `Unsupported ZIP method for ${entry.name}`,
      );
    }
    const compressed = buffer.subarray(dataOffset, dataEnd);
    return new Promise<number>((resolve, reject) => {
      const inflater = createInflateRaw();
      let emitted = 0;
      let settled = false;
      const fail = (error: BadRequestException) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      inflater.on('data', (chunk: Buffer) => {
        emitted += chunk.length;
        if (emitted > remainingBytes) {
          fail(
            this.invalid(
              'XLSX_ZIP_BOMB_RISK',
              'XLSX actual output exceeds 100MB',
            ),
          );
          inflater.destroy();
        }
      });
      inflater.on('error', (error) => {
        fail(
          this.invalid(
            'XLSX_INVALID_ZIP',
            `XLSX entry decompression failed: ${this.errorMessage(error)}`,
          ),
        );
      });
      inflater.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(emitted);
      });
      inflater.end(compressed);
    });
  }

  private async assertFullyDecodableImage(
    format: 'png' | 'jpeg' | 'webp',
    buffer: Buffer,
    expected: { width: number; height: number },
  ): Promise<void> {
    try {
      const image = sharp(buffer, {
        failOn: 'warning',
        limitInputPixels: SUPPLIER_EVIDENCE_MAX_IMAGE_PIXELS,
        sequentialRead: true,
      });
      const metadata = await image.metadata();
      const decoded = await image.raw().toBuffer({ resolveWithObject: true });
      if (
        metadata.format !== format ||
        decoded.info.width !== expected.width ||
        decoded.info.height !== expected.height
      ) {
        throw new Error('Decoded image metadata does not match file header');
      }
    } catch (error) {
      throw this.invalid(
        'IMAGE_DECODE_FAILED',
        `Image could not be fully decoded: ${this.errorMessage(error)}`,
      );
    }
  }

  private findSignatureBackwards(buffer: Buffer, signature: number): number {
    const minimum = Math.max(0, buffer.length - 65_557);
    for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
      if (buffer.readUInt32LE(offset) === signature) return offset;
    }
    return -1;
  }

  private looksEncryptedPdf(buffer: Buffer): boolean {
    return buffer
      .subarray(0, Math.min(buffer.length, 2_000_000))
      .includes(Buffer.from('/Encrypt'));
  }

  private async pdfInfo(
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<{ total: number }> {
    if (this.pdfParser) return this.pdfParser.getInfo(buffer, options);
    const result = await this.extractPdfInBoundedProcess(
      'info',
      buffer,
      options,
    );
    return { total: result.total };
  }

  private async pdfText(
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierPdfText> {
    if (this.pdfParser) return this.pdfParser.getText(buffer, options);
    return this.extractPdfInBoundedProcess('text', buffer, options);
  }

  private async extractPdfInBoundedProcess(
    mode: 'info' | 'text',
    buffer: Buffer,
    options?: SupplierNativeParseOptions,
  ): Promise<SupplierPdfText> {
    const signals = [
      options?.signal,
      options?.remainingBudgetMs === undefined
        ? undefined
        : AbortSignal.timeout(
            Math.max(
              1,
              Math.min(180_000, Math.floor(options.remainingBudgetMs)),
            ),
          ),
    ].filter((value): value is AbortSignal => !!value);
    const signal = signals.length ? AbortSignal.any(signals) : undefined;
    const releaseWorker = await PDF_WORKER_SEMAPHORE.acquire(signal);
    let sandbox: SupplierPdfSandboxLease | null = null;
    try {
      sandbox = await (this.pdfSandboxProvider ?? DEFAULT_PDF_SANDBOX).create();
      if (!sandbox) {
        throw new PdfSandboxUnavailableError(
          'A delegated cgroup-v2 memory controller is required for PDF parsing',
        );
      }
      if (signal?.aborted)
        throw new PdfResourceLimitError('PDF preparation cancelled');
      return await this.runPdfChild(mode, buffer, sandbox, signal);
    } finally {
      if (sandbox) await sandbox.cleanup();
      releaseWorker();
    }
  }

  private runPdfChild(
    mode: 'info' | 'text',
    buffer: Buffer,
    sandbox: SupplierPdfSandboxLease,
    signal?: AbortSignal,
  ): Promise<SupplierPdfText> {
    return new Promise((resolve, reject) => {
      const child = this.pdfChildSpawner(
        process.execPath,
        [
          '--max-old-space-size=192',
          '--max-semi-space-size=16',
          '-e',
          PDF_TEXT_EXTRACTOR_SCRIPT,
          mode,
          PDFJS_MODULE_URL,
          String(SUPPLIER_EVIDENCE_MAX_PDF_PAGES),
          String(SUPPLIER_EVIDENCE_MAX_TEXT_CHARS),
          String(MAX_PDF_TEXT_ITEMS),
          String(SUPPLIER_EVIDENCE_MAX_FILE_BYTES),
        ],
        {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let terminalError: Error | undefined;
      const terminate = (error: Error): void => {
        terminalError ??= error;
        if (!child.killed) child.kill('SIGKILL');
      };
      const timer = setTimeout(() => {
        terminate(
          new PdfResourceLimitError('PDF extraction wall-clock limit exceeded'),
        );
      }, this.pdfExtractionTimeoutMs);
      timer.unref();
      const abort = () =>
        terminate(new PdfResourceLimitError('PDF preparation cancelled'));
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > SUPPLIER_PDF_MAX_OUTPUT_BYTES) {
          terminate(
            new PdfResourceLimitError('PDF extraction output limit exceeded'),
          );
          return;
        }
        stdout.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= MAX_PDF_CHILD_STDERR_BYTES) stderr.push(chunk);
      });
      child.once('error', (error) => {
        terminate(error);
      });
      child.once('close', (code) => {
        void (async () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          if (await sandbox.didExceedMemory()) {
            terminalError = new PdfResourceLimitError(
              'PDF parser exceeded its cgroup memory limit',
            );
          }
          if (terminalError) {
            reject(terminalError);
            return;
          }
          if (code !== 0) {
            reject(
              new PdfResourceLimitError(
                `PDF parser process exited ${code}: ${Buffer.concat(stderr).toString('utf8').slice(0, 300)}`,
              ),
            );
            return;
          }
          try {
            const payload = JSON.parse(
              Buffer.concat(stdout).toString('utf8'),
            ) as
              | ({ ok: true } & SupplierPdfText)
              | {
                  ok: false;
                  kind: 'resource' | 'page_limit' | 'parse';
                  message: string;
                };
            if (!payload.ok) {
              if (payload.kind === 'resource') {
                reject(new PdfResourceLimitError(payload.message));
                return;
              }
              if (payload.kind === 'page_limit') {
                reject(new PdfPageLimitError(payload.message));
                return;
              }
              reject(new Error(payload.message));
              return;
            }
            if (
              !Number.isInteger(payload.total) ||
              payload.total < 1 ||
              payload.total > SUPPLIER_EVIDENCE_MAX_PDF_PAGES ||
              typeof payload.text !== 'string'
            ) {
              throw new Error('PDF parser response shape is invalid');
            }
            resolve({
              total: payload.total,
              text: payload.text,
              ...(payload.segments ? { segments: payload.segments } : {}),
            });
          } catch (error) {
            reject(
              new Error(
                `PDF parser returned an invalid bounded response: ${this.errorMessage(error)}`,
              ),
            );
          }
        })();
      });
      child.stdin.once('error', (error) => {
        terminate(error);
      });
      const pid = child.pid;
      if (pid === undefined) {
        terminate(new PdfSandboxUnavailableError('PDF child has no PID'));
        return;
      }
      void sandbox
        .attach(pid)
        .then(() => {
          if (!terminalError) child.stdin.end(buffer);
        })
        .catch((error: unknown) => {
          terminate(
            new PdfSandboxUnavailableError(
              `PDF child could not enter the memory cgroup: ${this.errorMessage(error)}`,
            ),
          );
        });
    });
  }

  private pdfManualReasonDetail(reason: string): string {
    if (reason === 'PDF_ENCRYPTED') {
      return 'Password-protected PDFs require manual transcription; passwords are not accepted';
    }
    if (reason === 'PDF_PAGE_LIMIT_EXCEEDED') {
      return `PDF exceeds the ${SUPPLIER_EVIDENCE_MAX_PDF_PAGES}-page processing limit`;
    }
    if (reason === 'PDF_SANDBOX_UNAVAILABLE') {
      return 'PDF parsing is disabled because a delegated cgroup-v2 memory sandbox is unavailable';
    }
    return 'PDF extraction exceeded bounded text, item, memory, output, or time limits';
  }

  private setPdfManualReason(
    validation: SupplierEvidenceValidation,
    reason: PdfManualReason,
  ): void {
    (validation as unknown as { manualReason?: PdfManualReason }).manualReason =
      reason;
  }

  private isPasswordError(error: unknown): boolean {
    const message =
      error instanceof Error ? `${error.name} ${error.message}` : String(error);
    return /password|encrypted/i.test(message);
  }

  private formatFromFileName(fileName: string): SupplierEvidenceFormat {
    const extension = fileName.toLowerCase().match(/\.[^.]+$/)?.[0];
    const mapping: Record<string, SupplierEvidenceFormat> = {
      '.pdf': 'pdf',
      '.xlsx': 'xlsx',
      '.csv': 'csv',
      '.txt': 'txt',
      '.png': 'png',
      '.jpg': 'jpeg',
      '.jpeg': 'jpeg',
      '.webp': 'webp',
    };
    const format = extension ? mapping[extension] : undefined;
    if (!format)
      throw this.invalid(
        'UNSUPPORTED_FILE_TYPE',
        'Unsupported supplier evidence file type',
      );
    return format;
  }

  private mimeForFormat(format: SupplierEvidenceFormat): string {
    return {
      pdf: 'application/pdf',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      csv: 'text/csv',
      txt: 'text/plain',
      png: 'image/png',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
    }[format];
  }

  private invalid(code: string, message: string): BadRequestException {
    return new BadRequestException({ code, message });
  }

  private errorMessage(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(
      0,
      300,
    );
  }
}
