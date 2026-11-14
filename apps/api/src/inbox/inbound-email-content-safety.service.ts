import { Injectable } from '@nestjs/common';
import type {
  IncomingEmailAttachmentEnvelope,
  IncomingEmailAttachmentLoader,
  IncomingEmailData,
  IncomingEmailMachineFacts,
} from '../email/email.types';
import {
  SUPPLIER_EVIDENCE_MAX_ARTIFACTS,
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
} from '../procurement/supplier-response-evidence.types';

export const INBOUND_EMAIL_MAX_BODY_BYTES = 2 * 1024 * 1024;
export const INBOUND_EMAIL_MAX_PROVIDER_ID_BYTES = 4096;
const MAX_SUBJECT_BYTES = 16 * 1024;
const MAX_ADDRESS_BYTES = 1024;
const MAX_OPTIONAL_ID_BYTES = 4096;
const MAX_RECEIVED_AT_BYTES = 128;
const MAX_MACHINE_FACT_BYTES = 1024;
const MAX_MACHINE_RECIPIENTS = 32;
const MAX_MACHINE_REFERENCES = 16;
const ACTIVE_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
  'image/svg+xml',
  'application/x-shockwave-flash',
]);
const ARCHIVE_OR_EXECUTABLE_EXTENSIONS = new Set([
  '7z',
  'apk',
  'bat',
  'bin',
  'cmd',
  'com',
  'dll',
  'dmg',
  'exe',
  'gz',
  'hta',
  'iso',
  'jar',
  'js',
  'msi',
  'ps1',
  'rar',
  'scr',
  'svg',
  'tar',
  'vbs',
  'xz',
  'zip',
]);
const EXPECTED_MIME_BY_EXTENSION: Readonly<Record<string, readonly string[]>> =
  {
    csv: ['text/csv', 'text/plain', 'application/vnd.ms-excel'],
    doc: ['application/msword'],
    docx: [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    jpeg: ['image/jpeg'],
    jpg: ['image/jpeg'],
    pdf: ['application/pdf'],
    png: ['image/png'],
    txt: ['text/plain'],
    webp: ['image/webp'],
    xls: ['application/vnd.ms-excel'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  };

export type InboundEmailContentVerdict =
  | { status: 'accepted'; message: IncomingEmailData }
  | {
      status: 'quarantined';
      code: string;
      /** Null means the runtime provider contract supplied no safe identity. */
      providerMessageId: string | null;
    };

@Injectable()
export class InboundEmailContentSafetyService {
  async inspect(message: unknown): Promise<InboundEmailContentVerdict> {
    if (!isRecord(message)) return quarantined(null, 'EMAIL_METADATA_INVALID');

    const providerMessageId = boundedRequiredText(
      message.providerMessageId,
      INBOUND_EMAIL_MAX_PROVIDER_ID_BYTES,
    );
    if (!providerMessageId) {
      return quarantined(null, 'EMAIL_PROVIDER_ID_INVALID');
    }
    const quarantine = (code: string): InboundEmailContentVerdict =>
      quarantined(providerMessageId, code);

    if ('observationFailureCode' in message) {
      const observationFailureCode = boundedRequiredText(
        message.observationFailureCode,
        128,
      );
      if (
        !observationFailureCode ||
        !/^EMAIL_[A-Z0-9_]+$/.test(observationFailureCode)
      ) {
        return quarantine('EMAIL_METADATA_INVALID');
      }
      return quarantine(observationFailureCode);
    }

    if ('bodyHtml' in message) {
      if (typeof message.bodyHtml !== 'string') {
        return quarantine('EMAIL_METADATA_INVALID');
      }
      if (message.bodyHtml.trim()) {
        return quarantine('EMAIL_ACTIVE_HTML_REJECTED');
      }
    }

    const subject = boundedString(message.subject, MAX_SUBJECT_BYTES);
    const fromEmail = boundedString(message.fromEmail, MAX_ADDRESS_BYTES);
    const fromName = nullableBoundedString(message.fromName, MAX_ADDRESS_BYTES);
    if (
      subject === null ||
      fromEmail === null ||
      fromName === undefined ||
      hasHeaderControls(subject) ||
      hasHeaderControls(fromEmail) ||
      (fromName !== null && hasHeaderControls(fromName))
    ) {
      return quarantine('EMAIL_HEADER_INVALID');
    }

    const receivedAt = boundedRequiredText(
      message.receivedAt,
      MAX_RECEIVED_AT_BYTES,
    );
    if (!receivedAt || Number.isNaN(Date.parse(receivedAt))) {
      return quarantine('EMAIL_METADATA_INVALID');
    }
    const providerThreadId = nullableBoundedOptionalText(
      message.providerThreadId,
      MAX_OPTIONAL_ID_BYTES,
    );
    const rfcMessageId = nullableBoundedOptionalText(
      message.rfcMessageId,
      MAX_OPTIONAL_ID_BYTES,
    );
    const sourceRunId = boundedOptionalText(
      message.sourceRunId,
      MAX_OPTIONAL_ID_BYTES,
    );
    const gmailMessageId = boundedOptionalText(
      message.gmailMessageId,
      INBOUND_EMAIL_MAX_PROVIDER_ID_BYTES,
    );
    if (
      providerThreadId === undefined ||
      rfcMessageId === undefined ||
      sourceRunId === null ||
      gmailMessageId === null
    ) {
      return quarantine('EMAIL_METADATA_INVALID');
    }

    const bodyResult = await readBodyText(message);
    if (bodyResult.status === 'quarantined') return quarantine(bodyResult.code);

    const machineFacts = inspectMachineFacts(message.machineFacts);
    if (machineFacts === undefined) {
      return quarantine('EMAIL_MACHINE_FACTS_INVALID');
    }

    const attachmentResult = inspectAttachments(message.attachments);
    if (attachmentResult.status === 'quarantined') {
      return quarantine(attachmentResult.code);
    }
    const attachmentLoader =
      typeof message.attachmentLoader === 'function'
        ? (message.attachmentLoader as IncomingEmailAttachmentLoader)
        : undefined;
    if (message.attachmentLoader !== undefined && !attachmentLoader) {
      return quarantine('EMAIL_ATTACHMENT_LOADER_INVALID');
    }

    return {
      status: 'accepted',
      message: {
        providerMessageId,
        ...(gmailMessageId === undefined ? {} : { gmailMessageId }),
        providerThreadId,
        rfcMessageId,
        fromEmail: fromEmail.trim().toLowerCase(),
        fromName: fromName?.trim() || null,
        subject: subject.trim(),
        bodyText: bodyResult.bodyText.replace(/\r\n?/g, '\n'),
        receivedAt,
        ...(machineFacts === null ? {} : { machineFacts }),
        ...(sourceRunId === undefined ? {} : { sourceRunId }),
        attachments: attachmentResult.attachments,
        ...(attachmentLoader ? { attachmentLoader } : {}),
      },
    };
  }
}

function inspectMachineFacts(
  value: unknown,
): IncomingEmailMachineFacts | null | undefined {
  if (value === undefined) return null;
  if (!isRecord(value) || !isRecord(value.recipients)) return undefined;
  const to = inspectAddressList(value.recipients.to);
  const cc = inspectAddressList(value.recipients.cc);
  const autoSubmitted = nullableBoundedOptionalText(
    value.autoSubmitted,
    MAX_MACHINE_FACT_BYTES,
  );
  const contentType = nullableBoundedOptionalText(
    value.contentType,
    MAX_MACHINE_FACT_BYTES,
  );
  const reportType = nullableBoundedOptionalText(
    value.reportType,
    MAX_MACHINE_FACT_BYTES,
  );
  const inReplyTo = nullableBoundedOptionalText(
    value.inReplyTo,
    MAX_MACHINE_FACT_BYTES,
  );
  const references = inspectReferenceList(value.references);
  if (
    !to ||
    !cc ||
    autoSubmitted === undefined ||
    contentType === undefined ||
    reportType === undefined ||
    inReplyTo === undefined ||
    references === undefined
  ) {
    return undefined;
  }
  return {
    recipients: { to, cc },
    autoSubmitted: autoSubmitted?.toLowerCase() ?? null,
    contentType: contentType?.toLowerCase() ?? null,
    reportType: reportType?.toLowerCase() ?? null,
    inReplyTo,
    references,
  };
}

function inspectAddressList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_MACHINE_RECIPIENTS) {
    return null;
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const address = boundedRequiredText(entry, MAX_ADDRESS_BYTES);
    if (!address || !address.includes('@')) return null;
    const normalized = address.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function inspectReferenceList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_MACHINE_REFERENCES) {
    return undefined;
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const reference = boundedRequiredText(entry, MAX_MACHINE_FACT_BYTES);
    if (!reference) return undefined;
    if (!seen.has(reference)) {
      seen.add(reference);
      result.push(reference);
    }
  }
  return result;
}

async function readBodyText(
  message: Record<string, unknown>,
): Promise<
  | { status: 'accepted'; bodyText: string }
  | { status: 'quarantined'; code: string }
> {
  if ('bodyText' in message) {
    if (typeof message.bodyText !== 'string') {
      return { status: 'quarantined', code: 'EMAIL_BODY_INVALID' };
    }
    if (!isPlainText(message.bodyText)) {
      return { status: 'quarantined', code: 'EMAIL_BODY_INVALID' };
    }
    if (
      Buffer.byteLength(message.bodyText, 'utf8') > INBOUND_EMAIL_MAX_BODY_BYTES
    ) {
      return { status: 'quarantined', code: 'EMAIL_BODY_LIMIT' };
    }
    return { status: 'accepted', bodyText: message.bodyText };
  }

  if (!isRecord(message.body)) {
    return { status: 'quarantined', code: 'EMAIL_BODY_READER_INVALID' };
  }
  if (message.body.contentType !== 'text/plain') {
    return {
      status: 'quarantined',
      code:
        message.body.contentType === 'text/html'
          ? 'EMAIL_ACTIVE_HTML_REJECTED'
          : 'EMAIL_BODY_READER_INVALID',
    };
  }
  if (typeof message.body.read !== 'function') {
    return { status: 'quarantined', code: 'EMAIL_BODY_READER_INVALID' };
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let totalBytes = 0;
  let bodyText = '';
  try {
    const readBody = message.body.read as (input: {
      readonly maxBytes: number;
    }) => unknown;
    const chunks: unknown = readBody({
      // One sentinel byte distinguishes an exact-limit body from truncation.
      maxBytes: INBOUND_EMAIL_MAX_BODY_BYTES + 1,
    });
    if (!chunks || typeof chunks !== 'object') {
      return { status: 'quarantined', code: 'EMAIL_BODY_READER_INVALID' };
    }
    for await (const chunk of chunks as AsyncIterable<unknown>) {
      if (!(chunk instanceof Uint8Array)) {
        return { status: 'quarantined', code: 'EMAIL_BODY_READER_INVALID' };
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > INBOUND_EMAIL_MAX_BODY_BYTES) {
        return { status: 'quarantined', code: 'EMAIL_BODY_LIMIT' };
      }
      bodyText += decoder.decode(chunk, { stream: true });
    }
    bodyText += decoder.decode();
  } catch {
    return { status: 'quarantined', code: 'EMAIL_BODY_READER_INVALID' };
  }
  if (!isPlainText(bodyText)) {
    return { status: 'quarantined', code: 'EMAIL_BODY_INVALID' };
  }
  return { status: 'accepted', bodyText };
}

function inspectAttachments(value: unknown):
  | {
      status: 'accepted';
      attachments: readonly IncomingEmailAttachmentEnvelope[];
    }
  | { status: 'quarantined'; code: string } {
  if (value === undefined) return { status: 'accepted', attachments: [] };
  if (!Array.isArray(value)) {
    return { status: 'quarantined', code: 'EMAIL_ATTACHMENT_METADATA_INVALID' };
  }
  if (value.length > SUPPLIER_EVIDENCE_MAX_ARTIFACTS) {
    return { status: 'quarantined', code: 'EMAIL_ATTACHMENT_COUNT_LIMIT' };
  }

  let totalBytes = 0;
  const paths = new Set<string>();
  const safeAttachments: IncomingEmailAttachmentEnvelope[] = [];
  for (const [ordinal, attachment] of value.entries()) {
    const inspected = inspectAttachment(attachment, ordinal, paths);
    if (typeof inspected === 'string') {
      return { status: 'quarantined', code: inspected };
    }
    totalBytes += inspected.declaredSize;
    if (totalBytes > SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES) {
      return { status: 'quarantined', code: 'EMAIL_ATTACHMENT_TOTAL_LIMIT' };
    }
    safeAttachments.push(inspected);
  }
  return { status: 'accepted', attachments: safeAttachments };
}

function inspectAttachment(
  value: unknown,
  ordinal: number,
  paths: Set<string>,
): IncomingEmailAttachmentEnvelope | string {
  if (!isRecord(value)) return 'EMAIL_ATTACHMENT_METADATA_INVALID';
  const fileName = boundedRequiredText(value.fileName, 1024);
  const mimeType = boundedRequiredText(value.mimeType, 255);
  const providerPartPath = boundedRequiredText(value.providerPartPath, 4096);
  if (!fileName || !mimeType || !providerPartPath) {
    return 'EMAIL_ATTACHMENT_METADATA_INVALID';
  }
  if (value.ordinal !== ordinal || paths.has(providerPartPath)) {
    return 'EMAIL_ATTACHMENT_IDENTITY_INVALID';
  }
  paths.add(providerPartPath);
  if (
    fileName.includes('\\') ||
    fileName.includes('/') ||
    hasAsciiControl(fileName) ||
    /[\u202a-\u202e\u2066-\u2069]/u.test(fileName) ||
    fileName === '.' ||
    fileName === '..'
  ) {
    return 'EMAIL_ATTACHMENT_NAME_UNSAFE';
  }
  if (
    !Number.isSafeInteger(value.declaredSize) ||
    (value.declaredSize as number) < 0
  ) {
    return 'EMAIL_ATTACHMENT_SIZE_INVALID';
  }
  const declaredSize = value.declaredSize as number;
  if (declaredSize > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
    return 'EMAIL_ATTACHMENT_FILE_LIMIT';
  }

  const normalizedMimeType = mimeType.toLowerCase();
  const extension = fileName.includes('.')
    ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
    : '';
  if (
    ACTIVE_MIME_TYPES.has(normalizedMimeType) ||
    ARCHIVE_OR_EXECUTABLE_EXTENSIONS.has(extension)
  ) {
    return 'EMAIL_ATTACHMENT_ACTIVE_CONTENT';
  }
  const expected = EXPECTED_MIME_BY_EXTENSION[extension];
  if (expected && !expected.includes(normalizedMimeType)) {
    return 'EMAIL_ATTACHMENT_TYPE_MISMATCH';
  }

  const providerAttachmentId = nullableBoundedOptionalText(
    value.providerAttachmentId,
    4096,
  );
  const contentId = nullableBoundedOptionalText(value.contentId, 1024);
  const disposition = nullableBoundedOptionalText(value.disposition, 255);
  if (
    providerAttachmentId === undefined ||
    contentId === undefined ||
    disposition === undefined
  ) {
    return 'EMAIL_ATTACHMENT_METADATA_INVALID';
  }
  return {
    providerAttachmentId,
    providerPartPath,
    ordinal,
    fileName,
    mimeType: normalizedMimeType,
    contentId,
    disposition: disposition?.toLowerCase() ?? null,
    declaredSize,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedRequiredText(value: unknown, maxBytes: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (
    !normalized ||
    Buffer.byteLength(normalized, 'utf8') > maxBytes ||
    hasAsciiControl(normalized)
  ) {
    return null;
  }
  return normalized;
}

function boundedString(value: unknown, maxBytes: number): string | null {
  return typeof value === 'string' &&
    Buffer.byteLength(value, 'utf8') <= maxBytes
    ? value
    : null;
}

function boundedOptionalText(
  value: unknown,
  maxBytes: number,
): string | undefined | null {
  if (value === undefined) return undefined;
  return boundedRequiredText(value, maxBytes);
}

function nullableBoundedOptionalText(
  value: unknown,
  maxBytes: number,
): string | null | undefined {
  if (value === undefined) return null;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized) return null;
  return boundedRequiredText(normalized, maxBytes) ?? undefined;
}

function nullableBoundedString(
  value: unknown,
  maxBytes: number,
): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  return Buffer.byteLength(value, 'utf8') <= maxBytes ? value : undefined;
}

function hasHeaderControls(value: string): boolean {
  return hasAsciiControl(value);
}

function isPlainText(value: string): boolean {
  return !Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return (
      code <= 8 ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    );
  });
}

function hasAsciiControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

function quarantined(
  providerMessageId: string | null,
  code: string,
): InboundEmailContentVerdict {
  return { status: 'quarantined', code, providerMessageId };
}
