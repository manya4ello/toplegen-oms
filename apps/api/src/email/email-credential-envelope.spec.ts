import {
  decryptEmailCredential,
  encryptEmailCredential,
  type EmailCredentialContext,
  type EmailCredentialKeyring,
} from './email-credential-envelope';

const CURRENT_KEY = Buffer.alloc(32, 0x11).toString('base64');
const PREVIOUS_KEY = Buffer.alloc(32, 0x22).toString('base64');

const context: EmailCredentialContext = {
  tenantId: 'tenant-a',
  connectorId: 'connector-a',
  provider: 'google',
  credentialType: 'oauth_token_set',
  purpose: 'provider_access',
};

const keyring: EmailCredentialKeyring = {
  currentKeyId: 'mail-key-2026-07',
  keys: {
    'mail-key-2026-07': CURRENT_KEY,
    'mail-key-2026-06': PREVIOUS_KEY,
  },
};

describe('email credential envelope', () => {
  it('round-trips structured credentials with the current key', () => {
    const encrypted = encryptEmailCredential(
      { accessToken: 'access', refreshToken: 'refresh' },
      context,
      keyring,
    );

    expect(encrypted).not.toContain('access');
    expect(encrypted).not.toContain('refresh');
    expect(
      decryptEmailCredential<{ accessToken: string; refreshToken: string }>(
        encrypted,
        context,
        keyring,
      ),
    ).toEqual({ accessToken: 'access', refreshToken: 'refresh' });
  });

  it('uses a fresh nonce for every encryption', () => {
    const first = encryptEmailCredential({ token: 'same' }, context, keyring);
    const second = encryptEmailCredential({ token: 'same' }, context, keyring);

    expect(first).not.toBe(second);
  });

  it('decrypts a previous-key envelope while writing only the current key', () => {
    const oldKeyring: EmailCredentialKeyring = {
      currentKeyId: 'mail-key-2026-06',
      keys: { 'mail-key-2026-06': PREVIOUS_KEY },
    };
    const encryptedWithPrevious = encryptEmailCredential(
      { refreshToken: 'previous' },
      context,
      oldKeyring,
    );
    const encryptedWithCurrent = encryptEmailCredential(
      { refreshToken: 'current' },
      context,
      keyring,
    );

    expect(
      decryptEmailCredential<{ refreshToken: string }>(
        encryptedWithPrevious,
        context,
        keyring,
      ),
    ).toEqual({ refreshToken: 'previous' });
    expect(readEnvelopeKeyId(encryptedWithCurrent)).toBe('mail-key-2026-07');
  });

  it.each([
    ['tenantId', { tenantId: 'tenant-b' }],
    ['connectorId', { connectorId: 'connector-b' }],
    ['provider', { provider: 'microsoft' }],
    ['credentialType', { credentialType: 'smtp_password' }],
    ['purpose', { purpose: 'revocation_escrow' }],
  ] as const)('rejects ciphertext moved across %s', (_field, change) => {
    const encrypted = encryptEmailCredential(
      { token: 'secret' },
      context,
      keyring,
    );

    expect(() =>
      decryptEmailCredential(encrypted, { ...context, ...change }, keyring),
    ).toThrow('Email credential cannot be decrypted');
  });

  it('rejects tampered, malformed, and unknown-key envelopes without plaintext', () => {
    const encrypted = encryptEmailCredential(
      { token: 'secret' },
      context,
      keyring,
    );
    const parsed = readEnvelope(encrypted);
    const tampered = writeEnvelope({
      ...parsed,
      ciphertext: flip(parsed.ciphertext),
    });
    const unknownKey = writeEnvelope({ ...parsed, keyId: 'mail-key-unknown' });

    for (const candidate of [
      tampered,
      unknownKey,
      'v1.not-base64url',
      '{}',
      '',
    ]) {
      expect(() => decryptEmailCredential(candidate, context, keyring)).toThrow(
        'Email credential cannot be decrypted',
      );
    }
  });

  it.each([
    [
      'missing current key',
      { currentKeyId: 'missing', keys: { present: CURRENT_KEY } },
    ],
    [
      'invalid key id',
      { currentKeyId: '../bad', keys: { '../bad': CURRENT_KEY } },
    ],
    [
      'short key',
      {
        currentKeyId: 'mail-key-2026-07',
        keys: { 'mail-key-2026-07': Buffer.alloc(16).toString('base64') },
      },
    ],
    [
      'non-canonical base64 key',
      {
        currentKeyId: 'mail-key-2026-07',
        keys: { 'mail-key-2026-07': '!!!!' },
      },
    ],
  ])('fails closed for %s configuration', (_label, invalidKeyring) => {
    expect(() =>
      encryptEmailCredential({ token: 'secret' }, context, invalidKeyring),
    ).toThrow('Invalid email credential keyring');
  });
});

interface TestEnvelope {
  version: number;
  keyId: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
}

function readEnvelope(value: string): TestEnvelope {
  const [, encoded] = value.split('.');
  return JSON.parse(
    Buffer.from(encoded!, 'base64url').toString('utf8'),
  ) as TestEnvelope;
}

function writeEnvelope(value: TestEnvelope): string {
  return `v1.${Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')}`;
}

function readEnvelopeKeyId(value: string): string {
  return readEnvelope(value).keyId;
}

function flip(value: string): string {
  const bytes = Buffer.from(value, 'base64url');
  bytes[0] = bytes[0]! ^ 0xff;
  return bytes.toString('base64url');
}
