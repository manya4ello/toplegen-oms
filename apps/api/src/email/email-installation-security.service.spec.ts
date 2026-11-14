import { EmailConnectorProvider } from '@prisma/client';
import { encryptEmailCredential } from './email-credential-envelope';
import { EmailInstallationSecurityService } from './email-installation-security.service';

const keyId = 'mail-key-1';
const keyring = {
  currentKeyId: keyId,
  keys: { [keyId]: Buffer.alloc(32, 7).toString('base64') },
};
const credentialContext = {
  tenantId: 'default',
  connectorId: '11111111-1111-4111-8111-111111111111',
  provider: EmailConnectorProvider.GOOGLE,
  credentialType: 'oauth',
  purpose: 'refresh_token',
};

function makeService(overrides: {
  stateGeneration?: bigint;
  connectorGeneration?: bigint;
  databaseChecks?: Record<string, bigint>;
  credentialKeyId?: string;
  envelope?: string;
} = {}) {
  const prisma = {
    tenant: { findMany: jest.fn().mockResolvedValue([{ id: 'default' }]) },
    emailSecurityState: {
      findMany: jest.fn().mockResolvedValue([
        {
          tenantId: 'default',
          restoreGeneration: overrides.stateGeneration ?? 1n,
          forwardOnlyBoundary: 'EMAIL_SECURITY_V1',
        },
      ]),
    },
    emailConnector: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: credentialContext.connectorId,
          tenantId: 'default',
          restoreGeneration: overrides.connectorGeneration ?? 1n,
        },
      ]),
    },
    emailConnectorCredential: {
      findMany: jest.fn().mockResolvedValue([
        {
          tenantId: credentialContext.tenantId,
          connectorId: credentialContext.connectorId,
          credentialType: credentialContext.credentialType,
          purpose: credentialContext.purpose,
          connector: { provider: credentialContext.provider },
          keyId: overrides.credentialKeyId ?? keyId,
          envelope:
            overrides.envelope ??
            encryptEmailCredential({ refreshToken: 'opaque' }, credentialContext, keyring),
          retiredAt: null,
        },
      ]),
    },
    $queryRawUnsafe: jest.fn().mockResolvedValue([
      {
        legacySecretRows: 0n,
        legacyActiveRows: 0n,
        aliasIntegrityBlockers: 0n,
        oauthEscrowRows: 0n,
        ...(overrides.databaseChecks ?? {}),
      },
    ]),
  };
  return {
    service: new EmailInstallationSecurityService(prisma as never, {
      getKeyring: () => keyring,
    }),
    prisma,
  };
}

describe('EmailInstallationSecurityService', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.EMAIL_RESTORE_GENERATION = '1';
    process.env.EMAIL_CREDENTIAL_PREVIOUS_KEY_IDS_JSON = '[]';
    process.env.DATABASE_AUTO_CONNECT = 'true';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('accepts matching continuity state and decryptable trusted credentials', async () => {
    const { service } = makeService();

    await expect(service.assertReady()).resolves.toEqual({
      status: 'ready',
      restoreGeneration: 1,
      tenants: 1,
      connectors: 1,
      activeCredentials: 1,
    });
  });

  it('blocks startup on restored state, legacy residue, or alias gaps', async () => {
    const { service } = makeService({
      stateGeneration: 2n,
      connectorGeneration: 0n,
      databaseChecks: {
        legacySecretRows: 1n,
        legacyActiveRows: 1n,
        aliasIntegrityBlockers: 2n,
        oauthEscrowRows: 1n,
      },
    });

    await expect(service.assertReady()).rejects.toThrow(
      /DATABASE_RESTORE_GENERATION_MISMATCH.*CONNECTOR_RESTORE_GENERATION_MISMATCH.*LEGACY_SECRET_RESIDUE.*LEGACY_READER_ACTIVE.*LEGACY_ALIAS_INTEGRITY.*OAUTH_ESCROW_RESIDUE/,
    );
  });

  it('blocks untrusted and undecryptable credential custody without leaking values', async () => {
    const untrusted = makeService({ credentialKeyId: 'retired-key' }).service;
    await expect(untrusted.assertReady()).rejects.toThrow(
      /CREDENTIAL_KEY_UNTRUSTED/,
    );

    const corrupt = makeService({ envelope: 'not-an-envelope' }).service;
    await expect(corrupt.assertReady()).rejects.toThrow(
      /CREDENTIAL_UNDECRYPTABLE/,
    );
  });

  it('skips the startup hook only when database auto-connect is explicitly disabled', async () => {
    process.env.DATABASE_AUTO_CONNECT = 'false';
    const { service, prisma } = makeService();

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(prisma.tenant.findMany).not.toHaveBeenCalled();
  });
});
