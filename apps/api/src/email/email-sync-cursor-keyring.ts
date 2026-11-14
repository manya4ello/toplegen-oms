import { loadEmailCredentialKeyringFromEnv } from './email-credential-vault.service';

const KEY_BYTES = 32;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface EmailSyncCursorKeyring {
  readonly currentKeyId: string;
  readonly currentKey: Buffer;
  readonly keys: ReadonlyMap<string, Buffer>;
}

/**
 * Mailbox cursors are durable operational state, so their signing key must not
 * rotate with an OAuth provider client secret. Reuse the installation-owned
 * mailbox custody keyring: cursors name their signing key and remain readable
 * while that key stays in the trusted previous-key set.
 */
export function loadEmailSyncCursorKeyring(): EmailSyncCursorKeyring {
  const configured = loadEmailCredentialKeyringFromEnv();
  if (!KEY_ID_PATTERN.test(configured.currentKeyId)) {
    throw invalidCursorKeyring();
  }

  const keys = new Map<string, Buffer>();
  for (const [keyId, encoded] of Object.entries(configured.keys)) {
    if (!KEY_ID_PATTERN.test(keyId)) throw invalidCursorKeyring();
    const decoded = Buffer.from(encoded, 'base64');
    if (
      decoded.length !== KEY_BYTES ||
      decoded.toString('base64') !== encoded
    ) {
      throw invalidCursorKeyring();
    }
    keys.set(keyId, decoded);
  }
  const currentKey = keys.get(configured.currentKeyId);
  if (!currentKey) throw invalidCursorKeyring();
  return {
    currentKeyId: configured.currentKeyId,
    currentKey,
    keys,
  };
}

function invalidCursorKeyring(): Error {
  return new Error('Email synchronization cursor custody is not configured');
}
