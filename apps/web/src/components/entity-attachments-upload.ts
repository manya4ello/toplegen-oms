export interface AttachmentUploadRecord {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  category: string;
  notes: string | null;
  uploadedBy: string;
  uploadedAt: string;
}

export interface EntityAttachmentUploadInput {
  file: File;
  entityType: string;
  entityId: string;
  entityLabel?: string;
  category?: string;
  notes?: string;
}

export interface UploadAttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface EntityAttachmentUploadDependencies {
  fetcher?: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
  storage?: UploadAttemptStorage;
  createKey?: () => string;
  createFormData?: () => FormData;
}

export class EntityAttachmentUploadError extends Error {
  constructor(
    readonly stage: 'prepare' | 'lookup' | 'upload',
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'EntityAttachmentUploadError';
  }
}

export interface EntityAttachmentUploadResult {
  attachment: AttachmentUploadRecord;
  recovered: boolean;
}

const inFlightUploads = new WeakMap<
  File,
  Map<string, Promise<EntityAttachmentUploadResult>>
>();

export function uploadEntityAttachment(
  input: EntityAttachmentUploadInput,
  dependencies: EntityAttachmentUploadDependencies = {},
): Promise<EntityAttachmentUploadResult> {
  const context = JSON.stringify({
    entityType: input.entityType,
    entityId: input.entityId,
    entityLabel: input.entityLabel ?? null,
    category: input.category ?? null,
    notes: input.notes ?? null,
  });
  const activeForFile = inFlightUploads.get(input.file) ?? new Map();
  const active = activeForFile.get(context);
  if (active) return active;

  const operation = Promise.resolve().then(async () => {
    let fingerprint: string;
    try {
      fingerprint = await requestFingerprint(input);
    } catch (error) {
      if (error instanceof EntityAttachmentUploadError) throw error;
      throw new EntityAttachmentUploadError(
        'prepare',
        error instanceof Error ? error.message : 'Upload fingerprint failed',
      );
    }
    return uploadWithRecovery(input, fingerprint, dependencies);
  });
  activeForFile.set(context, operation);
  inFlightUploads.set(input.file, activeForFile);
  return operation.finally(() => {
    if (activeForFile.get(context) === operation) {
      activeForFile.delete(context);
      if (activeForFile.size === 0) inFlightUploads.delete(input.file);
    }
  });
}

async function uploadWithRecovery(
  input: EntityAttachmentUploadInput,
  fingerprint: string,
  dependencies: EntityAttachmentUploadDependencies,
): Promise<EntityAttachmentUploadResult> {
  const storage = getStorage(dependencies.storage);
  const storageKey = `toplegen:entity-attachment-upload:${fingerprint}`;
  const idempotencyKey = getOrCreateIdempotencyKey(
    storage,
    storageKey,
    dependencies.createKey ?? createIdempotencyKey,
  );
  const fetcher = dependencies.fetcher ?? fetch;
  const entityUrl = `/api/proxy/attachments/entity/${encodeURIComponent(input.entityType)}/${encodeURIComponent(input.entityId)}`;

  let lookupResponse: Response;
  try {
    lookupResponse = await fetcher(entityUrl, {
      credentials: 'include',
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  } catch (error) {
    throw new EntityAttachmentUploadError(
      'lookup',
      error instanceof Error ? error.message : 'Upload result lookup failed',
    );
  }
  if (!lookupResponse.ok) {
    throw new EntityAttachmentUploadError(
      'lookup',
      `Upload result lookup failed (${lookupResponse.status})`,
      lookupResponse.status,
    );
  }

  const lookupBody = await readJson(lookupResponse);
  if (!isUploadLookupResponse(lookupBody)) {
    throw new EntityAttachmentUploadError(
      'lookup',
      'Upload result lookup returned an unexpected response',
    );
  }
  if (lookupBody.uploadResult) {
    removePendingKey(storage, storageKey);
    return { attachment: lookupBody.uploadResult, recovered: true };
  }

  const form = (dependencies.createFormData ?? (() => new FormData()))();
  form.append('file', input.file);
  form.append('entityType', input.entityType);
  form.append('entityId', input.entityId);
  if (input.entityLabel) form.append('entityLabel', input.entityLabel);
  if (input.category) form.append('category', input.category);
  if (input.notes) form.append('notes', input.notes);

  let uploadResponse: Response;
  try {
    uploadResponse = await fetcher('/api/proxy/attachments/upload', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: form,
    });
  } catch (error) {
    throw new EntityAttachmentUploadError(
      'upload',
      error instanceof Error ? error.message : 'Attachment upload failed',
    );
  }
  if (!uploadResponse.ok) {
    const body = await readJson(uploadResponse);
    const message =
      body &&
      typeof body === 'object' &&
      'message' in body &&
      typeof body.message === 'string'
        ? body.message
        : `Attachment upload failed (${uploadResponse.status})`;
    throw new EntityAttachmentUploadError(
      'upload',
      message,
      uploadResponse.status,
    );
  }

  const uploaded = await readJson(uploadResponse);
  if (!isAttachmentRecord(uploaded)) {
    // A 2xx with an unreadable body may still mean the server committed. Keep
    // the key so a later attempt can recover the exact durable result.
    throw new EntityAttachmentUploadError(
      'upload',
      'Attachment upload returned an unexpected response',
    );
  }

  removePendingKey(storage, storageKey);
  return { attachment: uploaded, recovered: false };
}

async function requestFingerprint(
  input: EntityAttachmentUploadInput,
): Promise<string> {
  const bytes = await input.file.arrayBuffer();
  const fileHash = await digest(bytes);
  const signature = JSON.stringify({
    entityType: input.entityType,
    entityId: input.entityId,
    entityLabel: input.entityLabel ?? null,
    category: input.category ?? null,
    notes: input.notes ?? null,
    fileName: input.file.name,
    fileSize: input.file.size,
    mimeType: input.file.type || 'application/octet-stream',
    fileHash,
  });
  return digest(new TextEncoder().encode(signature));
}

async function digest(bytes: BufferSource): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new EntityAttachmentUploadError(
      'prepare',
      'Secure upload fingerprinting is unavailable',
    );
  }
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

function getStorage(
  provided?: UploadAttemptStorage,
): UploadAttemptStorage {
  if (provided) return provided;
  try {
    if (typeof window !== 'undefined') return window.sessionStorage;
  } catch {
    // Fail closed below: an upload cannot safely begin without retaining its key.
  }
  throw new EntityAttachmentUploadError(
    'prepare',
    'Session storage is unavailable for safe upload recovery',
  );
}

function getOrCreateIdempotencyKey(
  storage: UploadAttemptStorage,
  storageKey: string,
  createKey: () => string,
): string {
  try {
    const existing = storage.getItem(storageKey);
    if (existing) return existing;
    const key = createKey();
    storage.setItem(storageKey, key);
    return key;
  } catch (error) {
    throw new EntityAttachmentUploadError(
      'prepare',
      error instanceof Error ? error.message : 'Upload key could not be saved',
    );
  }
}

function removePendingKey(
  storage: UploadAttemptStorage,
  storageKey: string,
): void {
  try {
    storage.removeItem(storageKey);
  } catch {
    // A retained key is safe: the next attempt will recover the same result.
  }
}

function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    throw new EntityAttachmentUploadError(
      'prepare',
      'Secure upload key generation is unavailable',
    );
  }
  return `entity-attachment-${globalThis.crypto.randomUUID()}`;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isUploadLookupResponse(
  value: unknown,
): value is { uploadResult: AttachmentUploadRecord | null } {
  return (
    value !== null &&
    typeof value === 'object' &&
    'uploadResult' in value &&
    (value.uploadResult === null || isAttachmentRecord(value.uploadResult))
  );
}

function isAttachmentRecord(value: unknown): value is AttachmentUploadRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<AttachmentUploadRecord>;
  return (
    typeof record.id === 'string' &&
    typeof record.fileName === 'string' &&
    typeof record.fileSize === 'number' &&
    typeof record.mimeType === 'string' &&
    typeof record.category === 'string' &&
    (typeof record.notes === 'string' || record.notes === null) &&
    typeof record.uploadedBy === 'string' &&
    typeof record.uploadedAt === 'string'
  );
}
