import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  admitBoundedDocx,
  DOCX_MIME_TYPE,
  DocxAdmissionError,
} from './bounded-docx-admission';
import { assertSupplierEvidenceNameAndMime } from './upload-safety';
import type { RemoteLegacyWordParser } from './legacy-word-worker.client';
import { LegacyWordError } from './legacy-word-native';
import type { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import {
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  type SupplierEvidenceEnvelopeValidation,
} from '../procurement/supplier-response-evidence.types';

type SupplierAdmission = Pick<
  SupplierDocumentExtractionService,
  'validateEvidenceEnvelope' | 'validateCleanEvidence'
>;
interface DocxEnvelope {
  format: 'docx';
  detectedMimeType: string;
  byteSize: number;
  byteHash: string;
}
interface WordEnvelope {
  format: 'doc';
  detectedMimeType: string;
  byteSize: number;
  byteHash: string;
}
type WordAdmission = Pick<RemoteLegacyWordParser, 'getText'>;
export type InboundEmailAttachmentEnvelope =
  | SupplierEvidenceEnvelopeValidation
  | DocxEnvelope
  | WordEnvelope;

function invalid(code: string, message: string): never {
  throw new BadRequestException({ code, message });
}

function isDocx(fileName: string): boolean {
  return extname(fileName).toLowerCase() === '.docx';
}

function isWord(fileName: string): boolean {
  return extname(fileName).toLowerCase() === '.doc';
}

function wordEnvelope(mimeType: string, buffer: Buffer): WordEnvelope {
  if (mimeType.toLowerCase() !== 'application/msword') {
    invalid('CONTENT_TYPE_MISMATCH', 'Word extension and canonical MIME must agree');
  }
  if (buffer.length === 0 || buffer.length > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
    invalid('FILE_SIZE_LIMIT_EXCEEDED', 'Word attachment is empty or exceeds the byte limit');
  }
  if (!buffer.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) {
    invalid('CONTENT_TYPE_MISMATCH', 'Word attachment must have a CFB signature');
  }
  return {
    format: 'doc',
    detectedMimeType: 'application/msword',
    byteSize: buffer.length,
    byteHash: createHash('sha256').update(buffer).digest('hex'),
  };
}

function docxEnvelope(
  fileName: string,
  mimeType: string,
  buffer: Buffer,
): DocxEnvelope {
  if (!isDocx(fileName) || mimeType.toLowerCase() !== DOCX_MIME_TYPE) {
    invalid('CONTENT_TYPE_MISMATCH', 'DOCX extension and canonical MIME must agree');
  }
  if (buffer.length === 0 || buffer.length > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
    invalid('FILE_SIZE_LIMIT_EXCEEDED', 'DOCX attachment is empty or exceeds the byte limit');
  }
  if (!buffer.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'))) {
    invalid('CONTENT_TYPE_MISMATCH', 'DOCX attachment must have a ZIP signature');
  }
  return {
    format: 'docx',
    detectedMimeType: DOCX_MIME_TYPE,
    byteSize: buffer.length,
    byteHash: createHash('sha256').update(buffer).digest('hex'),
  };
}

function assertWordByteIdentity(
  envelope: DocxEnvelope | WordEnvelope,
  buffer: Buffer,
): void {
  if (
    envelope.byteSize !== buffer.length ||
    envelope.byteHash !== createHash('sha256').update(buffer).digest('hex')
  ) {
    invalid(
      'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION',
      `Inbound ${envelope.format === 'docx' ? 'DOCX' : 'Word'} bytes changed after envelope validation`,
    );
  }
}

/** Inbox-only policy. Supplier upload/capture policy continues to reject Word. */
export function validateInboundEmailAttachmentEnvelope(
  fileName: string,
  mimeType: string,
  buffer: Buffer,
  supplier: SupplierAdmission,
): InboundEmailAttachmentEnvelope {
  if (isWord(fileName)) return wordEnvelope(mimeType, buffer);
  return isDocx(fileName)
    ? docxEnvelope(fileName, mimeType, buffer)
    : supplier.validateEvidenceEnvelope(fileName, mimeType, buffer);
}

export async function validateCleanInboundEmailAttachment(
  envelope: InboundEmailAttachmentEnvelope,
  buffer: Buffer,
  supplier: SupplierAdmission,
  wordParser?: WordAdmission,
): Promise<void> {
  if (envelope.format === 'doc') {
    await admitWord(envelope, buffer, wordParser);
    return;
  }
  if (envelope.format !== 'docx') {
    await supplier.validateCleanEvidence(envelope, buffer);
    return;
  }
  await admitDocx(envelope, buffer);
}

async function admitDocx(envelope: DocxEnvelope, buffer: Buffer): Promise<void> {
  assertWordByteIdentity(envelope, buffer);
  try {
    await admitBoundedDocx(buffer);
  } catch (error) {
    if (!(error instanceof DocxAdmissionError)) throw error;
    invalid(
      error.outcome === 'resource_limit'
        ? 'DOCX_RESOURCE_LIMIT'
        : error.outcome === 'unsupported' ? 'DOCX_UNSUPPORTED' : 'DOCX_INVALID',
      `DOCX attachment refused: ${error.reason}`,
    );
  }
  // Admission yields to the event loop. Bind its verdict to the same scanned
  // bytes, including mutations made while ZIP/XML admission was suspended.
  assertWordByteIdentity(envelope, buffer);
}

async function admitWord(
  envelope: WordEnvelope,
  buffer: Buffer,
  wordParser?: WordAdmission,
): Promise<void> {
  assertWordByteIdentity(envelope, buffer);
  try {
    if (!wordParser) throw new LegacyWordError('WORD_SANDBOX_UNAVAILABLE');
    // Only the isolated worker parses CFB. Empty native text remains admissible:
    // converter success does not establish complete source coverage.
    await wordParser.getText(buffer);
  } catch (error) {
    if (!(error instanceof LegacyWordError)) throw error;
    invalid(error.code, error.message);
  }
  assertWordByteIdentity(envelope, buffer);
}

/** Storage repeats Word admission independently before reserving quota. */
export async function validateInboundEmailAttachmentForStorage(
  fileName: string,
  mimeType: string,
  buffer: Buffer,
  wordParser?: WordAdmission,
): Promise<void> {
  if (isWord(fileName)) {
    await admitWord(wordEnvelope(mimeType, buffer), buffer, wordParser);
    return;
  }
  if (!isDocx(fileName)) {
    assertSupplierEvidenceNameAndMime({ originalname: fileName, mimetype: mimeType });
    return;
  }
  await admitDocx(docxEnvelope(fileName, mimeType, buffer), buffer);
}
