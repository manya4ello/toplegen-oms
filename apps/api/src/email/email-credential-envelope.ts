import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const ENVELOPE_VERSION = 1;
const ENVELOPE_PREFIX = 'v1';
const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const KEY_BYTES = 32;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface EmailCredentialContext {
  tenantId: string;
  connectorId: string;
  provider: string;
  credentialType: string;
  purpose: string;
}

export interface EmailCredentialKeyring {
  currentKeyId: string;
  keys: Readonly<Record<string, string>>;
}

interface EmailCredentialEnvelopeV1 {
  version: 1;
  keyId: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
}

export function encryptEmailCredential(
  credential: unknown,
  context: EmailCredentialContext,
  keyring: EmailCredentialKeyring,
): string {
  const keys = validateKeyring(keyring);
  const aad = buildAssociatedData(context);
  const serialized = JSON.stringify(credential);
  if (serialized === undefined) {
    throw new Error('Email credential must be JSON-serializable');
  }

  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, keys.current, nonce, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([
    cipher.update(serialized, 'utf8'),
    cipher.final(),
  ]);
  const envelope: EmailCredentialEnvelopeV1 = {
    version: ENVELOPE_VERSION,
    keyId: keyring.currentKeyId,
    nonce: nonce.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
    authTag: cipher.getAuthTag().toString('base64url'),
  };

  return `${ENVELOPE_PREFIX}.${Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')}`;
}

export function decryptEmailCredential<T = unknown>(
  stored: string,
  context: EmailCredentialContext,
  keyring: EmailCredentialKeyring,
): T {
  const keys = validateKeyring(keyring);
  const aad = buildAssociatedData(context);

  try {
    const envelope = parseEnvelope(stored);
    const key = keys.all.get(envelope.keyId);
    if (!key) throw new Error('unknown key');

    const nonce = decodeBase64Url(envelope.nonce, NONCE_BYTES);
    const authTag = decodeBase64Url(envelope.authTag, AUTH_TAG_BYTES);
    const ciphertext = decodeBase64Url(envelope.ciphertext);
    const decipher = createDecipheriv(ALGORITHM, key, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');

    return JSON.parse(plaintext) as T;
  } catch {
    throw new Error('Email credential cannot be decrypted');
  }
}

function validateKeyring(keyring: EmailCredentialKeyring): {
  current: Buffer;
  all: Map<string, Buffer>;
} {
  try {
    if (!keyring || !isSafeKeyId(keyring.currentKeyId) || !keyring.keys) {
      throw new Error('invalid shape');
    }

    const entries = Object.entries(keyring.keys);
    if (entries.length === 0) throw new Error('empty keyring');
    const all = new Map<string, Buffer>();
    for (const [keyId, encodedKey] of entries) {
      if (!isSafeKeyId(keyId) || typeof encodedKey !== 'string') {
        throw new Error('invalid key entry');
      }
      const key = decodeCanonicalBase64(encodedKey);
      if (key.length !== KEY_BYTES) throw new Error('invalid key size');
      all.set(keyId, key);
    }

    const current = all.get(keyring.currentKeyId);
    if (!current) throw new Error('missing current key');
    return { current, all };
  } catch {
    throw new Error('Invalid email credential keyring');
  }
}

function buildAssociatedData(context: EmailCredentialContext): Buffer {
  const fields = [
    context?.tenantId,
    context?.connectorId,
    context?.provider,
    context?.credentialType,
    context?.purpose,
  ];
  for (const value of fields) {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > 256 ||
      value.trim() !== value ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      throw new Error('Invalid email credential context');
    }
  }

  return Buffer.from(JSON.stringify([ENVELOPE_VERSION, ...fields]), 'utf8');
}

function parseEnvelope(stored: string): EmailCredentialEnvelopeV1 {
  if (typeof stored !== 'string') throw new Error('invalid envelope');
  const parts = stored.split('.');
  if (
    parts.length !== 2 ||
    parts[0] !== ENVELOPE_PREFIX ||
    !parts[1] ||
    !BASE64URL_PATTERN.test(parts[1])
  ) {
    throw new Error('invalid envelope');
  }

  const decoded = Buffer.from(parts[1], 'base64url');
  if (decoded.toString('base64url') !== parts[1]) {
    throw new Error('non-canonical envelope');
  }
  const candidate = JSON.parse(
    decoded.toString('utf8'),
  ) as Partial<EmailCredentialEnvelopeV1>;
  if (
    !candidate ||
    candidate.version !== ENVELOPE_VERSION ||
    !isSafeKeyId(candidate.keyId) ||
    typeof candidate.nonce !== 'string' ||
    typeof candidate.ciphertext !== 'string' ||
    typeof candidate.authTag !== 'string'
  ) {
    throw new Error('invalid envelope');
  }

  return candidate as EmailCredentialEnvelopeV1;
}

function decodeCanonicalBase64(value: string): Buffer {
  if (!BASE64_PATTERN.test(value)) throw new Error('invalid base64');
  const decoded = Buffer.from(value, 'base64');
  if (decoded.toString('base64') !== value)
    throw new Error('non-canonical base64');
  return decoded;
}

function decodeBase64Url(value: string, exactBytes?: number): Buffer {
  if (!BASE64URL_PATTERN.test(value)) throw new Error('invalid base64url');
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) {
    throw new Error('non-canonical base64url');
  }
  if (exactBytes !== undefined && decoded.length !== exactBytes) {
    throw new Error('invalid encoded size');
  }
  return decoded;
}

function isSafeKeyId(value: unknown): value is string {
  return typeof value === 'string' && KEY_ID_PATTERN.test(value);
}
