export type UploadedResponseChannel = "file" | "whatsapp" | "portal";

export interface UploadedResponseFileDescriptor {
  name: string;
  size: number;
  type: string;
  lastModified: number;
}

export interface UploadedResponseDraft {
  sourceChannel: UploadedResponseChannel;
  sourceOccurredAt: string;
  sourceExternalId: string | null;
  senderSnapshot: string;
  attestationNote: string;
  files: UploadedResponseFileDescriptor[];
}

export interface UploadedResponseSubmissionIdentity {
  fingerprint: string;
  key: string;
}

export type UploadedResponseIssueCode =
  | "SENDER_REQUIRED"
  | "ATTESTATION_REQUIRED"
  | "SOURCE_DATE_REQUIRED"
  | "FILES_REQUIRED"
  | "FILES_LIMIT"
  | "FILES_SIZE_LIMIT";

export interface UploadedResponseIssue {
  code: UploadedResponseIssueCode;
  path: string;
}

export function defaultUploadedResponseDraft(): UploadedResponseDraft {
  return {
    sourceChannel: "file",
    sourceOccurredAt: new Date().toISOString(),
    sourceExternalId: null,
    senderSnapshot: "",
    attestationNote: "",
    files: [],
  };
}

export function describeUploadedFiles(
  files: File[],
): UploadedResponseFileDescriptor[] {
  return files.map((file) => ({
    name: file.name,
    size: file.size,
    type: file.type,
    lastModified: file.lastModified,
  }));
}

export function validateUploadedResponseDraft(
  draft: UploadedResponseDraft,
): UploadedResponseIssue[] {
  const issues: UploadedResponseIssue[] = [];
  if (!draft.senderSnapshot.trim()) {
    issues.push({ code: "SENDER_REQUIRED", path: "senderSnapshot" });
  }
  if (!draft.attestationNote.trim()) {
    issues.push({ code: "ATTESTATION_REQUIRED", path: "attestationNote" });
  }
  if (
    !draft.sourceOccurredAt ||
    Number.isNaN(Date.parse(draft.sourceOccurredAt))
  ) {
    issues.push({ code: "SOURCE_DATE_REQUIRED", path: "sourceOccurredAt" });
  }
  if (draft.files.length === 0) {
    issues.push({ code: "FILES_REQUIRED", path: "files" });
  }
  if (draft.files.length > 10) {
    issues.push({ code: "FILES_LIMIT", path: "files" });
  }
  if (
    draft.files.reduce((sum, file) => sum + file.size, 0) >
    50 * 1024 * 1024
  ) {
    issues.push({ code: "FILES_SIZE_LIMIT", path: "files" });
  }
  return issues;
}

export function uploadedResponseFingerprint(draft: UploadedResponseDraft) {
  return JSON.stringify({
    ...draft,
    senderSnapshot: draft.senderSnapshot.trim(),
    attestationNote: draft.attestationNote.trim(),
    sourceExternalId: draft.sourceExternalId?.trim() || null,
  });
}

export function prepareUploadedResponseSubmission(
  current: UploadedResponseSubmissionIdentity | null,
  draft: UploadedResponseDraft,
  createKey: () => string,
): UploadedResponseSubmissionIdentity {
  const fingerprint = uploadedResponseFingerprint(draft);
  return current?.fingerprint === fingerprint
    ? current
    : { fingerprint, key: createKey() };
}

export function uploadedResponseStorageKey(
  tenantId: string,
  userId: string,
  inquiryId: string,
) {
  return `toplegen:uploaded-supplier-response:v1:${tenantId}:${userId}:${inquiryId}`;
}

export function recoverUploadedResponseView(
  result: UploadedSupplierResponseResult,
): {
  revision: SupplierOfferRevision | null;
  reviewed: ReviewSupplierOfferRevisionResult | null;
} {
  return {
    revision: result.parse.latestRevision,
    reviewed: result.reviewed,
  };
}
import type {
  ReviewSupplierOfferRevisionResult,
  SupplierOfferRevision,
  UploadedSupplierResponseResult,
} from "@/lib/domain";
