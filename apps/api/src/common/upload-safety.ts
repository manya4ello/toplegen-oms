import { BadRequestException } from '@nestjs/common';

/**
 * Upload safety primitives (FEAT-089).
 *
 * Each upload endpoint should validate two things server-side regardless of
 * any client-side gating:
 *   1. Size — already enforced by `FileInterceptor({ limits: { fileSize } })`
 *      at the multer level, so oversized streams are dropped early.
 *   2. Filename extension and declared MIME — multer does not check these.
 *      Endpoints select a policy and call `assertFileTypeAllowed`.
 *
 * Common admission requires an allowed final extension and a compatible MIME.
 * Empty MIME and application/octet-stream are fallback metadata for allowed
 * extensions. Comparison normalizes case and MIME whitespace only; the raw
 * filename, MIME and file object remain unchanged for storage and identities.
 *
 * This validates metadata, not bytes: both names and declared MIME are supplied
 * by the client. It does not authenticate file signatures, Office containers,
 * PDF content or SVG content. Supplier evidence has its own narrower gate and
 * byte validation; generic uploads do not inherit that validation.
 */

export interface FileTypePolicy {
  /** Lower-cased MIME types advertised by the policy; compatible aliases below. */
  mimeTypes: readonly string[];
  /** Lower-cased file extensions (with leading dot) that are accepted. */
  extensions: readonly string[];
  /** Human-readable description for error messages, e.g. ".pdf, .docx, .xlsx". */
  description: string;
}

/** Office documents + PDF — used by general entity attachments and Wiki. */
export const OFFICE_DOCUMENTS_POLICY: FileTypePolicy = {
  mimeTypes: [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'text/markdown',
  ],
  extensions: [
    '.pdf',
    '.doc',
    '.docx',
    '.xls',
    '.xlsx',
    '.ppt',
    '.pptx',
    '.txt',
    '.csv',
    '.md',
  ],
  description: '.pdf, .doc(x), .xls(x), .ppt(x), .txt, .csv, .md',
};

/** Images — used for logos, stamps, photo attachments on activities. */
export const IMAGES_POLICY: FileTypePolicy = {
  mimeTypes: [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/svg+xml',
  ],
  extensions: ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'],
  description: '.png, .jpg, .webp, .gif, .svg',
};

/** Office docs + images — broadest "any reasonable attachment" policy. */
export const ATTACHMENTS_ANY_POLICY: FileTypePolicy = {
  mimeTypes: [...OFFICE_DOCUMENTS_POLICY.mimeTypes, ...IMAGES_POLICY.mimeTypes],
  extensions: [
    ...OFFICE_DOCUMENTS_POLICY.extensions,
    ...IMAGES_POLICY.extensions,
  ],
  description: `${OFFICE_DOCUMENTS_POLICY.description}, ${IMAGES_POLICY.description}`,
};

/** Specific MIME compatibility for common metadata admission, not byte validation. */
const COMMON_MIME_BY_EXTENSION: Readonly<Record<string, readonly string[]>> = {
  '.pdf': ['application/pdf'],
  '.doc': ['application/msword'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/x-zip-compressed',
  ],
  '.xls': ['application/vnd.ms-excel'],
  '.xlsx': [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/x-zip-compressed',
  ],
  '.ppt': ['application/vnd.ms-powerpoint'],
  '.pptx': [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/x-zip-compressed',
  ],
  '.txt': ['text/plain'],
  '.csv': ['text/csv', 'text/plain', 'application/vnd.ms-excel'],
  '.md': ['text/markdown', 'text/plain'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.webp': ['image/webp'],
  '.gif': ['image/gif'],
  '.svg': ['image/svg+xml'],
};

/**
 * Supplier-response evidence is intentionally narrower than generic entity
 * attachments. These files are parsed automatically, so an allowed extension
 * and the matching declared MIME are both mandatory. Byte-level validation is
 * performed by SupplierDocumentExtractionService before evidence is linked.
 */
export const SUPPLIER_EVIDENCE_POLICY: FileTypePolicy = {
  mimeTypes: [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv',
    'text/plain',
    'image/png',
    'image/jpeg',
    'image/webp',
  ],
  extensions: [
    '.pdf',
    '.xlsx',
    '.csv',
    '.txt',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
  ],
  description: '.pdf, .xlsx, .csv, .txt, .png, .jpg/.jpeg, .webp',
};

const SUPPLIER_EVIDENCE_MIME_BY_EXTENSION: Readonly<
  Record<string, readonly string[]>
> = {
  '.pdf': ['application/pdf'],
  '.xlsx': [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
  '.csv': ['text/csv'],
  '.txt': ['text/plain'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.webp': ['image/webp'],
};

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx < 0) return '';
  return fileName.slice(idx).toLowerCase();
}

/**
 * Requires a policy-listed final extension and a compatible declared MIME.
 * Empty/octet-stream MIME is accepted only with an allowed extension.
 * This metadata check does not inspect or sanitize file bytes.
 */
export function assertFileTypeAllowed(
  file: Pick<Express.Multer.File, 'mimetype' | 'originalname'>,
  policy: FileTypePolicy,
): void {
  const mt = file.mimetype?.trim().toLowerCase() ?? '';
  const ext = getExtension(file.originalname ?? '');
  const extOk = ext.length > 0 && policy.extensions.includes(ext);
  const mimeOk =
    mt === '' ||
    mt === 'application/octet-stream' ||
    (COMMON_MIME_BY_EXTENSION[ext]?.includes(mt) ?? false);
  if (!extOk || !mimeOk) {
    throw new BadRequestException(
      `File type not allowed (${file.mimetype || 'unknown'}). Accepted: ${policy.description}`,
    );
  }
}

/**
 * Throws BadRequestException if the file exceeds `maxBytes`. Belt-and-braces
 * check on top of `FileInterceptor({ limits: { fileSize } })` — useful when
 * a route accepts the file via a different transport (raw body, base64).
 */
export function assertFileSizeWithin(
  file: Pick<Express.Multer.File, 'size' | 'originalname'>,
  maxBytes: number,
): void {
  if (file.size > maxBytes) {
    const limitMb = Math.round(maxBytes / (1024 * 1024));
    throw new BadRequestException(
      `File too large (${file.originalname || 'unknown'}). Max ${limitMb} MB.`,
    );
  }
}

/** Strict name/MIME gate for automatically processed supplier evidence. */
export function assertSupplierEvidenceNameAndMime(
  file: Pick<Express.Multer.File, 'mimetype' | 'originalname'>,
): void {
  const extension = getExtension(file.originalname ?? '');
  const mimeType = file.mimetype?.trim().toLowerCase() ?? '';
  const expectedMimeTypes = SUPPLIER_EVIDENCE_MIME_BY_EXTENSION[extension];
  if (!expectedMimeTypes || !expectedMimeTypes.includes(mimeType)) {
    throw new BadRequestException({
      code: 'SUPPLIER_EVIDENCE_TYPE_MISMATCH',
      message: `Supplier evidence type must match both extension and declared MIME. Accepted: ${SUPPLIER_EVIDENCE_POLICY.description}`,
    });
  }
}

/**
 * Multipart options for an upload whose file name is kept.
 *
 * Browsers send the file name as UTF-8, but multer decodes it as latin1 unless
 * told otherwise, so every Cyrillic or Hebrew letter was stored as two Latin-1
 * characters and a contract uploaded as "Договор 220526-DEL.pdf" came back
 * with an unreadable name (FEAT-143). `defParamCharset` is handed straight to
 * busboy; Nest's `MulterOptions` type does not declare it, so it is spread in
 * rather than written inline.
 */
export const UTF8_FILE_NAMES = { defParamCharset: 'utf8' } as const;
