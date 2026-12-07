import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../../auth/auth.types';
import { AttachmentsService } from '../../attachments/attachments.service';
import { PrismaService } from '../../database/prisma.service';
import { EmailConnectorAccessService } from '../../email/email-connector-access.service';
import {
  SupplierDocumentExtractionService,
  type NativeTextSegment,
} from '../../procurement/supplier-document-extraction.service';
import {
  DOCX_MIME_TYPE,
  type DocxCoverage,
  type DocxCoverageReason,
} from '../../common/bounded-docx-admission';
import {
  InboxDocxSourceService,
  type InboxDocxNativeResult,
} from './inbox-docx-source.service';
import { InboxOcrProvider, type InboxOcrReceipt } from './inbox-ocr.provider';
import { RemoteLegacyWordParser } from '../../common/legacy-word-worker.client';
import { INBOX_LEGACY_WORD_METHOD, InboxLegacyWordSourceService, type InboxLegacyWordNativeResult } from './inbox-legacy-word-source.service';

export const INBOX_SOURCE_SCHEMA_VERSION = 2;
import { INBOX_SOURCE_POLICY_VERSION } from './inbox-extraction-source-version';
export { INBOX_SOURCE_POLICY_VERSION };
const MAX_FILES = 10;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const MAX_BODY_POINTS = 100_000;
const MAX_INPUT_POINTS = 12_000;
const PREPARATION_MS = 180_000;
const OCR_REQUEST_OUTPUT_TOKENS = 2_048;
const OCR_MESSAGE_OUTPUT_TOKENS = 4_096;

type Manifest = Prisma.SalesIntakeEmailAttachmentGetPayload<{
  include: { attachment: true };
}>;
type Message = Prisma.SalesIntakeMessageGetPayload<Record<string, never>>;
export type InboxSourceOutcome =
  | 'included'
  | 'empty'
  | 'pending'
  | 'failed'
  | 'quarantined'
  | 'missing'
  | 'unsupported'
  | 'needs_ocr'
  | 'resource_limit';

export interface InboxSourceEntry {
  sourceId: string;
  kind: 'body' | 'attachment';
  fileName?: string;
  outcome: InboxSourceOutcome;
  reason?: string;
  method: string | null;
  version: string | null;
  byteHash: string | null;
  textHash: string | null;
  nativeCharCount: number;
  includedCharCount: number;
  truncatedCharCount: number;
  nativeCoverage?: DocxCoverage;
  coverageReasons?: DocxCoverageReason[];
  /** Absent for legacy/native evidence; never inferred from a file extension. */
  basis?: 'ocr_transcription';
  visualCoverage?: 'unknown';
  ocr?: InboxOcrReceipt & {
    status: 'succeeded' | 'needs_manual' | 'failed';
    failureCode?: string;
    transcriptHash: string | null;
  };
  windows: Array<{
    windowId: string;
    start: number;
    end: number;
    segments: NativeTextSegment[];
  }>;
}

export interface InboxSourceCoverage {
  status: 'complete' | 'partial' | 'unknown';
  declaredAttachmentCount: number | null;
  representedAttachmentCount: number;
  unrepresentedAttachmentCount: number | null;
  sources: InboxSourceEntry[];
}

/** Internal server-derived identity, never a request DTO or a persisted transcription. */
export interface InboxSourceSnapshot {
  tenantId: string;
  threadId: string;
  messageId: string;
  sourceSchemaVersion: number;
  sourceHash: string;
  bodyHash: string;
  message: Message;
  manifests: Manifest[];
  manifestCount: number;
  declaredAttachmentCount: number | null;
  unrepresentedAttachmentCount: number | null;
  captureKnown: boolean;
  packageLimited: boolean;
}

export interface PreparedInboxSources {
  sourceHash: string;
  sourceSchemaVersion: number;
  sourceCoverage: InboxSourceCoverage;
  /** Only these exact windows may be sent to the provider or used as evidence. */
  windows: Array<{
    sourceId: string;
    windowId: string;
    text: string;
    start: number;
    end: number;
    segments: NativeTextSegment[];
  }>;
  inputCharCount: number;
  inputTruncated: boolean;
  outcome: 'ready' | 'no_text' | 'incomplete';
  /** Internal only: final fencing covers every verified byte consumer. */
  consumedSourceIds?: string[];
}

@Injectable()
export class InboxExtractionSourceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly attachments: AttachmentsService,
    private readonly native: SupplierDocumentExtractionService,
    private readonly access: EmailConnectorAccessService,
    private readonly docx: InboxDocxSourceService = new InboxDocxSourceService(),
    private readonly ocr?: InboxOcrProvider,
    private readonly word: InboxLegacyWordSourceService = new InboxLegacyWordSourceService(new RemoteLegacyWordParser()),
  ) {}

  /** Metadata only: GET identity discovery neither loads binaries nor parses. */
  async captureSnapshot(
    threadId: string,
    messageId: string,
    actor: AuthUser,
    tx?: Prisma.TransactionClient,
  ): Promise<InboxSourceSnapshot> {
    if (!this.prisma.connectionEnabled)
      throw new NotFoundException('Durable email sources unavailable');
    await this.access.requireThreadCapability(actor, threadId, 'read', tx);
    const db = tx ?? this.prisma;
    const message = await db.salesIntakeMessage.findFirst({
      where: {
        id: messageId,
        threadId,
        direction: 'incoming',
        thread: { tenantId: actor.tenantId, sourceType: 'email' },
      },
    });
    if (!message)
      throw new NotFoundException('Incoming email message not found');
    const where = { tenantId: actor.tenantId, threadId, messageId };
    const manifestCount = await db.salesIntakeEmailAttachment.count({ where });
    const manifests = await db.salesIntakeEmailAttachment.findMany({
      where,
      orderBy: [{ ordinal: 'asc' }, { id: 'asc' }],
      take: MAX_FILES,
      include: { attachment: true },
    });
    const declaredAttachmentCount = message.emailAttachmentDescriptorCount;
    const captureKnown =
      message.emailAttachmentDescriptorSealedAt !== null &&
      message.emailAttachmentDescriptorHash !== null &&
      declaredAttachmentCount !== null &&
      ['accepted', 'rejected'].includes(
        message.emailAttachmentDescriptorStatus ?? '',
      );
    const unrepresentedAttachmentCount =
      declaredAttachmentCount === null
        ? null
        : Math.max(
            0,
            Math.max(declaredAttachmentCount, manifestCount) - manifests.length,
          );
    const totalSize = message.emailAttachmentDeclaredTotalSize;
    const packageLimited =
      message.emailAttachmentDescriptorStatus === 'rejected' ||
      manifestCount > MAX_FILES ||
      (declaredAttachmentCount ?? 0) > MAX_FILES ||
      (totalSize !== null && totalSize > BigInt(MAX_PACKAGE_BYTES)) ||
      manifests.reduce(
        (sum, manifest) =>
          sum + Math.max(manifest.declaredSize, manifest.actualSize ?? 0),
        0,
      ) > MAX_PACKAGE_BYTES;
    const bodyHash = digest(message.bodyText);
    const identity = {
      schema: INBOX_SOURCE_SCHEMA_VERSION,
      policy: INBOX_SOURCE_POLICY_VERSION,
      engine: 'supplier-document-native-v1',
      tenantId: actor.tenantId,
      threadId,
      messageId,
      bodyHash,
      descriptor: {
        hash: message.emailAttachmentDescriptorHash,
        count: declaredAttachmentCount,
        totalSize: totalSize?.toString() ?? null,
        sealed: message.emailAttachmentDescriptorSealedAt !== null,
        status: message.emailAttachmentDescriptorStatus,
      },
      manifestCount,
      manifests: manifests.map((manifest) => manifestIdentity(manifest)),
    };
    return {
      tenantId: actor.tenantId,
      threadId,
      messageId,
      sourceSchemaVersion: INBOX_SOURCE_SCHEMA_VERSION,
      sourceHash: digest(JSON.stringify(identity)),
      bodyHash,
      message,
      manifests,
      manifestCount,
      declaredAttachmentCount,
      unrepresentedAttachmentCount,
      captureKnown,
      packageLimited,
    };
  }

  /** Called only after the caller reserves its fenced extraction lease. */
  async prepare(
    snapshot: InboxSourceSnapshot,
    actor: AuthUser,
    options: {
      signal?: AbortSignal;
      remainingBudgetMs?: number;
      beforeDispatch?: () => Promise<void>;
    } = {},
  ): Promise<PreparedInboxSources> {
    if (snapshot.tenantId !== actor.tenantId)
      throw new NotFoundException('Email sources not found');
    await this.access.requireThreadCapability(actor, snapshot.threadId, 'read');
    const requestedBudget = options.remainingBudgetMs ?? PREPARATION_MS;
    const budget = Number.isFinite(requestedBudget)
      ? Math.max(0, Math.min(PREPARATION_MS, requestedBudget))
      : 0;
    const deadline = performance.now() + budget;
    const remaining = () => Math.max(0, deadline - performance.now());
    const expired = () => options.signal?.aborted || remaining() <= 0;
    let ocrAllowance = OCR_MESSAGE_OUTPUT_TOKENS;
    const consumedSourceIds: string[] = [];
    const texts = new Map<
      string,
      { text: string; segments: NativeTextSegment[] }
    >();
    const body = prefix(snapshot.message.bodyText, MAX_BODY_POINTS);
    const entries: InboxSourceEntry[] = [entry('body', 'body')];
    const bodyEntry = entries[0]!;
    bodyEntry.method = 'email_body';
    bodyEntry.version = INBOX_SOURCE_POLICY_VERSION;
    bodyEntry.textHash = digest(body.text);
    bodyEntry.nativeCharCount = body.count;
    bodyEntry.outcome = body.text.trim() ? 'included' : 'empty';
    texts.set('body', { text: body.text, segments: [] });

    for (const manifest of snapshot.manifests) {
      const source = entry(
        `attachment:${manifest.id}`,
        'attachment',
        manifest.fileName,
      );
      source.byteHash = manifest.contentHash;
      entries.push(source);
      const isWord = /\.doc$/i.test(manifest.fileName) && manifest.mimeType === 'application/msword';
      if (isWord) {
        source.nativeCoverage = 'unknown';
      }
      if (manifest.status === 'quarantined') {
        source.outcome = 'quarantined';
        continue;
      }
      if (manifest.status === 'failed') {
        source.outcome = 'failed';
        continue;
      }
      if (manifest.status !== 'stored') {
        source.outcome = 'pending';
        continue;
      }
      if (
        snapshot.packageLimited ||
        manifest.declaredSize > MAX_FILE_BYTES ||
        (manifest.actualSize ?? 0) > MAX_FILE_BYTES
      ) {
        source.outcome = 'resource_limit';
        source.reason = 'capture_limit';
        continue;
      }
      if (expired()) {
        source.outcome = 'resource_limit';
        source.reason = 'preparation_timeout';
        continue;
      }
      if (
        !manifest.attachmentId ||
        manifest.actualSize === null ||
        !manifest.contentHash ||
        !manifest.attachment ||
        manifest.attachment.uploadState !== 'ready'
      ) {
        source.outcome = 'missing';
        continue;
      }
      const isDocx =
        /\.docx$/i.test(manifest.fileName) &&
        manifest.mimeType === DOCX_MIME_TYPE;
      if (!isDocx && !isWord && !/\.(pdf|xlsx|csv|txt|png|jpe?g|webp)$/i.test(manifest.fileName)) {
        source.outcome = /\.(png|jpe?g|webp|tiff?|bmp)$/i.test(
          manifest.fileName,
        )
          ? 'needs_ocr'
          : 'unsupported';
        continue;
      }
      let bytes: Buffer;
      let result:
        | Awaited<ReturnType<SupplierDocumentExtractionService['extractNative']>>
        | InboxDocxNativeResult
        | InboxLegacyWordNativeResult;
      try {
        const verified = await this.attachments.readVerifiedInboundIntakeSource(
          manifest.attachmentId,
          actor,
          {
            fileName: manifest.fileName,
            mimeType: manifest.mimeType,
            fileSize: manifest.actualSize,
            contentHash: manifest.contentHash,
          },
        );
        if (
          verified.provenance.messageId !== snapshot.messageId ||
          verified.provenance.threadId !== snapshot.threadId ||
          verified.provenance.manifestId !== manifest.id ||
          verified.binary.tenantId !== actor.tenantId ||
          verified.binary.entityType !== 'sales_intake_message' ||
          verified.binary.entityId !== snapshot.messageId ||
          verified.binary.contentHash !== manifest.contentHash ||
          verified.binary.buffer.length !== manifest.actualSize ||
          digest(verified.binary.buffer) !== manifest.contentHash
        ) {
          throw new ConflictException({
            code: 'EMAIL_EXTRACTION_SOURCE_CHANGED',
            message: 'Email source identity changed',
          });
        }
        bytes = verified.binary.buffer;
        consumedSourceIds.push(source.sourceId);
        // Record verified Word/DOCX consumption even when its remaining budget ends
        // before the adapter starts. Final publication must fence these bytes.
        if (isDocx || isWord) {
          source.method = isWord ? INBOX_LEGACY_WORD_METHOD : 'inbox-docx-native-v1';
          source.version = '1';
        }
        if (expired()) {
          source.outcome = 'resource_limit';
          source.reason = 'preparation_timeout';
          continue;
        }
        if (isWord) {
          result = await this.word.extractNative(
            manifest.fileName, manifest.mimeType, bytes,
            { remainingBudgetMs: remaining(), signal: options.signal },
          );
        } else if (isDocx) {
          result = await this.docx.extractNative(
            manifest.fileName,
            manifest.mimeType,
            verified.binary.buffer,
            { remainingBudgetMs: remaining(), signal: options.signal },
          );
        } else {
          const validation = await this.native.validateEvidence(
            manifest.fileName,
            manifest.mimeType,
            verified.binary.buffer,
            { remainingBudgetMs: remaining(), signal: options.signal },
          );
          if (expired()) {
            source.outcome = 'resource_limit';
            source.reason = 'preparation_timeout';
            continue;
          }
          result = await this.native.extractNative(
            validation,
            verified.binary.buffer,
            { remainingBudgetMs: remaining(), signal: options.signal },
          );
        }
        source.method = result.method;
        source.version = result.version;
        if (expired()) {
          source.outcome = 'resource_limit';
          source.reason = 'preparation_timeout';
          continue;
        }
        if (result.status === 'needs_manual') {
          source.outcome =
            result.failureCode === 'EMPTY_EXTRACTION'
              ? 'empty'
              : /LIMIT|RESOURCE/.test(result.failureCode)
                ? 'resource_limit'
                : 'failed';
          source.reason = result.failureCode;
          continue;
        }
        if (result.status === 'succeeded' && 'nativeCoverage' in result) {
          source.nativeCoverage = result.nativeCoverage;
          source.coverageReasons = [...result.coverageReasons];
        }
        if (result.status === 'succeeded') {
          const nativeText = result.text;
          source.textHash = digest(nativeText);
          source.nativeCharCount = countPoints(nativeText);
          const hasLiteralText = isWord
            ? result.segments?.some((segment) => segment.kind === 'literal' && nativeText.slice(segment.start, segment.end).trim())
            : nativeText.trim();
          source.outcome = hasLiteralText ? 'included' : 'empty';
          texts.set(source.sourceId, { text: nativeText, segments: result.segments ?? [] });
        }
      } catch (error) {
        if (error instanceof ConflictException) {
          const response = error.getResponse();
          const code =
            typeof response === 'object' &&
            response !== null &&
            'code' in response
              ? response.code
              : null;
          if (
            code === 'INTAKE_SOURCE_BINARY_UNREADABLE' ||
            code === 'INTAKE_SOURCE_BINARY_INCOMPLETE'
          ) {
            source.outcome = 'missing';
            continue;
          }
          throw error;
        }
        if (
          error instanceof NotFoundException ||
          error instanceof ForbiddenException
        )
          throw error;
        source.outcome = expired() ? 'resource_limit' : 'failed';
        source.reason = expired()
          ? 'preparation_timeout'
          : 'native_source_unavailable';
        continue;
      }
      const nativePdf = result.status === 'succeeded' && result.method === 'native_pdf_text'
        ? result : undefined;
      // Even a populated text layer does not establish raster coverage. A known
      // textless page makes this a mixed PDF; submit the whole document once.
      if (nativePdf || result.status === 'needs_ocr') source.visualCoverage = 'unknown';
      const pageCount = nativePdf?.segmentMetadata?.pageCount;
      const textPages = nativePdf
        ? new Set(nativePdf.segments?.filter((s) => s.kind === 'literal' && s.end > s.start).map((s) => s.page)).size
        : 0;
      const mixedPdf = typeof pageCount === 'number' && pageCount > textPages;
      if (result.status !== 'needs_ocr' && !mixedPdf) continue;
      if (result.status === 'needs_ocr') source.outcome = 'needs_ocr';
      if (!this.ocr) {
        source.reason = 'AI_UNAVAILABLE';
        continue;
      }
      if (ocrAllowance < OCR_REQUEST_OUTPUT_TOKENS) {
        if (!texts.has(source.sourceId)) source.outcome = 'resource_limit';
        source.reason = 'ocr_message_output_limit';
        continue;
      }
      // Reserve the requested ceiling before dispatch; failed/unknown usage is
      // never refunded, and the serial loop cannot pay for a third document.
      ocrAllowance -= OCR_REQUEST_OUTPUT_TOKENS;
      const transcription = await this.ocr.transcribe({
        buffer: bytes,
        fileName: manifest.fileName,
        mimeType: manifest.mimeType,
        remainingBudgetMs: remaining(),
        signal: options.signal,
        beforeDispatch: async () => {
          await this.access.requireThreadCapability(actor, snapshot.threadId, 'read');
          await options.beforeDispatch?.();
        },
      });
      // This await is deliberately outside the native-source catch: authority,
      // database and attempt callback errors must reach the caller unchanged.
      source.ocr = {
        provider: transcription.provider,
        model: transcription.model,
        responseId: transcription.responseId,
        usage: transcription.usage,
        status: transcription.status,
        transcriptHash: transcription.status === 'succeeded' ? digest(transcription.text) : null,
        ...(transcription.status === 'succeeded' ? {} : { failureCode: transcription.failureCode }),
      };
      if (expired()) {
        source.outcome = 'resource_limit';
        source.reason = 'preparation_timeout';
        continue;
      }
      if (transcription.status !== 'succeeded') {
        if (!texts.has(source.sourceId)) source.outcome = transcription.status === 'failed' ? 'failed' : 'needs_ocr';
        source.reason = transcription.failureCode;
        continue;
      }
      source.basis = 'ocr_transcription';
      source.method = 'inbox-ocr-transcription-v1';
      source.version = '1';
      source.textHash = source.ocr.transcriptHash;
      source.nativeCharCount = countPoints(transcription.text);
      source.outcome = 'included';
      texts.set(source.sourceId, {
        text: transcription.text,
        segments: [{ start: 0, end: transcription.text.length, kind: 'literal' }],
      });
    }

    // Redistribute unused per-source shares; each nonempty source gets a fair prefix.
    const eligible = entries.filter((source) => source.outcome === 'included');
    const allocations = new Map<string, number>();
    let available = MAX_INPUT_POINTS;
    let pending = [...eligible];
    while (pending.length && available > 0) {
      const share = Math.max(1, Math.floor(available / pending.length));
      const next: InboxSourceEntry[] = [];
      for (const source of pending) {
        const current = allocations.get(source.sourceId) ?? 0;
        const textLength = countPoints(texts.get(source.sourceId)!.text);
        const allocation = Math.min(share, available, textLength - current);
        allocations.set(source.sourceId, current + allocation);
        available -= allocation;
        if (current + allocation < textLength) next.push(source);
      }
      pending = next;
    }
    const windows: PreparedInboxSources['windows'] = [];
    for (const source of entries) {
      const native = texts.get(source.sourceId);
      const included = native
        ? prefix(native.text, allocations.get(source.sourceId) ?? 0).text
        : '';
      source.includedCharCount = countPoints(included);
      source.truncatedCharCount =
        source.outcome === 'included'
          ? Math.max(0, source.nativeCharCount - source.includedCharCount)
          : source.kind === 'body'
            ? Math.max(0, source.nativeCharCount - MAX_BODY_POINTS)
            : 0;
      if (!included) continue;
      const segments = native!.segments
        .filter((segment) => segment.start < included.length && segment.end > 0)
        .map((segment) => ({
          ...segment,
          start: Math.max(0, segment.start),
          end: Math.min(included.length, segment.end),
        }));
      const window = {
        windowId: `${source.sourceId}:w0`,
        start: 0,
        end: included.length,
        segments,
      };
      source.windows = [window];
      windows.push({ sourceId: source.sourceId, ...window, text: included });
    }
    // An exhausted serial preparation budget cannot start paid model work,
    // including with body or earlier-source windows prepared before expiry.
    if (expired()) {
      windows.length = 0;
      for (const source of entries) {
        if (source.outcome !== 'included') continue;
        source.outcome = 'resource_limit';
        source.reason = 'preparation_timeout';
        source.windows = [];
        source.includedCharCount = 0;
        source.truncatedCharCount = source.nativeCharCount;
      }
    }
    const incomplete =
      snapshot.packageLimited ||
      (snapshot.unrepresentedAttachmentCount ?? 0) > 0 ||
      snapshot.declaredAttachmentCount !== snapshot.manifestCount ||
      entries.some(
        (source) =>
          !['included', 'empty'].includes(source.outcome) ||
          source.truncatedCharCount > 0 ||
          source.nativeCoverage === 'partial',
      );
    const status =
      !snapshot.captureKnown ||
      entries.some((source) => source.nativeCoverage === 'unknown' || source.visualCoverage === 'unknown')
      ? 'unknown'
      : incomplete
        ? 'partial'
        : 'complete';
    return {
      sourceHash: snapshot.sourceHash,
      sourceSchemaVersion: snapshot.sourceSchemaVersion,
      consumedSourceIds,
      sourceCoverage: {
        status,
        declaredAttachmentCount: snapshot.declaredAttachmentCount,
        representedAttachmentCount: snapshot.manifests.length,
        unrepresentedAttachmentCount: snapshot.unrepresentedAttachmentCount,
        sources: entries,
      },
      windows,
      inputCharCount: windows.reduce(
        (sum, window) => sum + countPoints(window.text),
        0,
      ),
      inputTruncated: entries.some((source) => source.truncatedCharCount > 0),
      outcome: windows.length
        ? 'ready'
        : status === 'complete'
          ? 'no_text'
          : 'incomplete',
    };
  }

  /** Durable receipt: hashes, coverage and included coordinates, without source text. */
  toSnapshotJson(
    snapshot: InboxSourceSnapshot,
    prepared: PreparedInboxSources,
    generation: number,
  ): Prisma.InputJsonObject {
    if (
      snapshot.sourceHash !== prepared.sourceHash ||
      !Number.isSafeInteger(generation) ||
      generation < 0
    )
      throw new ConflictException('Invalid email source receipt identity');
    return JSON.parse(
      JSON.stringify({
        sourceSchemaVersion: INBOX_SOURCE_SCHEMA_VERSION,
        policyVersion: INBOX_SOURCE_POLICY_VERSION,
        sourceHash: snapshot.sourceHash,
        generation,
        bodyHash: snapshot.bodyHash,
        descriptor: {
          hash: snapshot.message.emailAttachmentDescriptorHash,
          count: snapshot.declaredAttachmentCount,
          status: snapshot.message.emailAttachmentDescriptorStatus,
          sealed: snapshot.captureKnown,
          declaredTotalSize:
            snapshot.message.emailAttachmentDeclaredTotalSize?.toString() ??
            null,
        },
        manifests: snapshot.manifests.map((manifest) =>
          manifestIdentity(manifest),
        ),
        sourceCoverage: prepared.sourceCoverage,
        outcome: prepared.outcome,
        inputCharCount: prepared.inputCharCount,
        inputTruncated: prepared.inputTruncated,
      }),
    ) as Prisma.InputJsonObject;
  }
}

function entry(
  sourceId: string,
  kind: 'body' | 'attachment',
  fileName?: string,
): InboxSourceEntry {
  return {
    sourceId,
    kind,
    ...(fileName === undefined
      ? {}
      : {
          fileName: fileName
            .replace(/[\u0000-\u001f\u007f/\\]/g, '_')
            .slice(0, 160),
        }),
    outcome: 'empty',
    method: null,
    version: null,
    byteHash: null,
    textHash: null,
    nativeCharCount: 0,
    includedCharCount: 0,
    truncatedCharCount: 0,
    windows: [],
  };
}

function manifestIdentity(manifest: Manifest) {
  return {
    id: manifest.id,
    ordinal: manifest.ordinal,
    tenantId: manifest.tenantId,
    threadId: manifest.threadId,
    messageId: manifest.messageId,
    status: manifest.status,
    attachmentId: manifest.attachmentId,
    fileName: manifest.fileName,
    mimeType: manifest.mimeType,
    declaredSize: manifest.declaredSize,
    actualSize: manifest.actualSize,
    contentHash: manifest.contentHash,
    provider: manifest.provider,
    connectorId: manifest.connectorId,
    providerMessageId: manifest.providerMessageId,
    providerPartPath: manifest.providerPartPath,
    providerAttachmentId: manifest.providerAttachmentId,
    attachment: manifest.attachment
      ? {
          uploadState: manifest.attachment.uploadState,
          fileSize: manifest.attachment.fileSize,
          contentHash: manifest.attachment.contentHash,
          entityType: manifest.attachment.entityType,
          entityId: manifest.attachment.entityId,
          fileName: manifest.attachment.fileName,
          mimeType: manifest.attachment.mimeType,
        }
      : null,
  };
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}
function countPoints(value: string): number {
  let count = 0;
  for (const unused of value) {
    void unused;
    count += 1;
  }
  return count;
}
function prefix(value: string, limit: number): { text: string; count: number } {
  let count = 0;
  let end = 0;
  for (const point of value) {
    count += 1;
    if (count <= limit) end += point.length;
  }
  return { text: value.slice(0, end), count };
}
