import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  EmailCredentialVaultService,
  loadEmailCredentialKeyringFromEnv,
} from './email-credential-vault.service';
import {
  decryptEmailCredential,
  encryptEmailCredential,
} from './email-credential-envelope';

const CURRENT_KEY = Buffer.alloc(32, 0x31).toString('base64');
const PREVIOUS_KEY = Buffer.alloc(32, 0x32).toString('base64');
const keyring = {
  currentKeyId: 'mail-key-current',
  keys: {
    'mail-key-current': CURRENT_KEY,
    'mail-key-previous': PREVIOUS_KEY,
  },
};

const connector = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-a',
  provider: 'GOOGLE',
  credentialGeneration: 3,
  restoreGeneration: BigInt(2),
};

function makeService() {
  const tx = {
    emailConnector: {
      findFirst: jest.fn().mockResolvedValue(connector),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    emailConnectorCredential: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockImplementation((args: { create: object }) =>
        Promise.resolve({
          id: 'credential-a',
          ...args.create,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      ),
    },
    emailSyncCheckpoint: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const service = new EmailCredentialVaultService(prisma as never, {
    getKeyring: () => keyring,
  });
  return { service, prisma, tx };
}

describe('EmailCredentialVaultService', () => {
  it('stores only a purpose-bound encrypted envelope and returns safe metadata', async () => {
    const { service, tx } = makeService();
    const secret = {
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
    };

    const result = await service.writeCredential({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      credentialType: 'oauth_token_set',
      purpose: 'provider_access',
      expectedConnectorGeneration: 3,
      expectedRestoreGeneration: connector.restoreGeneration,
      value: secret,
    });

    const data = tx.emailConnectorCredential.upsert.mock.calls[0]![0].create;
    expect(data.envelope).toMatch(/^v1\./);
    expect(JSON.stringify(data)).not.toContain('access-secret');
    expect(JSON.stringify(data)).not.toContain('refresh-secret');
    expect(result).not.toHaveProperty('envelope');
    expect(result).toMatchObject({ keyId: 'mail-key-current', generation: 4 });
    expect(tx.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          credentialGeneration: 3,
          restoreGeneration: connector.restoreGeneration,
        }),
      }),
    );
    expect(tx.emailSyncCheckpoint.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: connector.tenantId,
        connectorId: connector.id,
      },
      data: {
        credentialGeneration: 4,
        leaseEpoch: { increment: BigInt(1) },
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
  });

  it('uses connector generation CAS and never commits a stale credential candidate', async () => {
    const { service, tx } = makeService();
    tx.emailConnector.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.writeCredential({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        expectedConnectorGeneration: 2,
        expectedRestoreGeneration: connector.restoreGeneration,
        value: { refreshToken: 'losing-secret' },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.emailConnectorCredential.upsert).not.toHaveBeenCalled();
  });

  it('advances every active credential purpose atomically when one purpose rotates', async () => {
    const { service, tx } = makeService();
    const contexts = [
      {
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        value: { refreshToken: 'old-refresh-secret' },
      },
      {
        credentialType: 'oauth_token_set',
        purpose: 'revocation_escrow',
        value: { refreshToken: 'old-revocation-secret' },
      },
    ];
    tx.emailConnectorCredential.findMany.mockResolvedValue(
      contexts.map((credential, index) => ({
        id: `credential-${index}`,
        tenantId: connector.tenantId,
        connectorId: connector.id,
        credentialType: credential.credentialType,
        purpose: credential.purpose,
        envelope: encryptEmailCredential(
          credential.value,
          {
            tenantId: connector.tenantId,
            connectorId: connector.id,
            provider: connector.provider,
            credentialType: credential.credentialType,
            purpose: credential.purpose,
          },
          keyring,
        ),
        envelopeVersion: 1,
        keyId: keyring.currentKeyId,
        generation: 3,
        expiresAt: null,
        retiredAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );

    await service.writeCredential({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      credentialType: 'oauth_token_set',
      purpose: 'provider_access',
      expectedConnectorGeneration: 3,
      expectedRestoreGeneration: connector.restoreGeneration,
      value: { refreshToken: 'rotated-refresh-secret' },
    });

    expect(tx.emailConnectorCredential.upsert).toHaveBeenCalledTimes(2);
    const writes = tx.emailConnectorCredential.upsert.mock.calls.map(
      ([args]) => args.create,
    );
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purpose: 'provider_access',
          generation: 4,
        }),
        expect.objectContaining({
          purpose: 'revocation_escrow',
          generation: 4,
        }),
      ]),
    );
    const decrypted = Object.fromEntries(
      writes.map((write) => [
        write.purpose,
        decryptEmailCredential(
          write.envelope,
          {
            tenantId: connector.tenantId,
            connectorId: connector.id,
            provider: connector.provider,
            credentialType: write.credentialType,
            purpose: write.purpose,
          },
          keyring,
        ),
      ]),
    );
    expect(decrypted).toEqual({
      provider_access: { refreshToken: 'rotated-refresh-secret' },
      revocation_escrow: { refreshToken: 'old-revocation-secret' },
    });
  });

  it('writes multiple supplied credential purposes with one generation claim', async () => {
    const { service, tx } = makeService();

    const result = await service.writeCredentialSet({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      expectedConnectorGeneration: 3,
      expectedRestoreGeneration: connector.restoreGeneration,
      credentials: [
        {
          credentialType: 'smtp_password',
          purpose: 'provider_send',
          value: { password: 'send-secret' },
        },
        {
          credentialType: 'imap_password',
          purpose: 'provider_read',
          value: { password: 'read-secret' },
        },
      ],
    });

    expect(tx.emailConnector.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.emailConnectorCredential.upsert).toHaveBeenCalledTimes(2);
    expect(result).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ purpose: 'provider_send', generation: 4 }),
        expect.objectContaining({ purpose: 'provider_read', generation: 4 }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('send-secret');
    expect(JSON.stringify(result)).not.toContain('read-secret');
  });

  it('fails the whole rotation when another active purpose cannot be decrypted', async () => {
    const { service, tx } = makeService();
    tx.emailConnectorCredential.findMany.mockResolvedValue([
      {
        id: 'credential-unreadable',
        tenantId: connector.tenantId,
        connectorId: connector.id,
        credentialType: 'oauth_token_set',
        purpose: 'revocation_escrow',
        envelope: encryptEmailCredential(
          { refreshToken: 'must-not-be-lost' },
          {
            tenantId: connector.tenantId,
            connectorId: connector.id,
            provider: connector.provider,
            credentialType: 'oauth_token_set',
            purpose: 'revocation_escrow',
          },
          {
            currentKeyId: 'unavailable-key',
            keys: {
              'unavailable-key': Buffer.alloc(32, 0x77).toString('base64'),
            },
          },
        ),
        envelopeVersion: 1,
        keyId: 'unavailable-key',
        generation: 3,
        expiresAt: null,
        retiredAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    await expect(
      service.writeCredential({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        expectedConnectorGeneration: 3,
        expectedRestoreGeneration: connector.restoreGeneration,
        value: { refreshToken: 'candidate-secret' },
      }),
    ).rejects.toThrow('Email credential cannot be decrypted');
    expect(tx.emailConnectorCredential.upsert).not.toHaveBeenCalled();
    expect(tx.emailSyncCheckpoint.updateMany).not.toHaveBeenCalled();
  });

  it('fails closed if the connector identity does not exist in the tenant', async () => {
    const { service, tx } = makeService();
    tx.emailConnector.findFirst.mockResolvedValue(null);

    await expect(
      service.writeCredential({
        tenantId: 'tenant-b',
        connectorId: connector.id,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        expectedConnectorGeneration: 3,
        expectedRestoreGeneration: connector.restoreGeneration,
        value: { refreshToken: 'secret' },
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('decrypts only with matching tenant, connector, provider, type and purpose', async () => {
    const { service, tx } = makeService();
    await service.writeCredential({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      credentialType: 'oauth_token_set',
      purpose: 'provider_access',
      expectedConnectorGeneration: 3,
      expectedRestoreGeneration: connector.restoreGeneration,
      value: { refreshToken: 'bound-secret' },
    });
    const stored = tx.emailConnectorCredential.upsert.mock.calls[0]![0].create;
    tx.emailConnectorCredential.findFirst.mockResolvedValue(stored);

    await expect(
      service.readCredential<{ refreshToken: string }>({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        expectedCredentialGeneration: 4,
        expectedRestoreGeneration: connector.restoreGeneration,
      }),
    ).resolves.toEqual({ refreshToken: 'bound-secret' });
    await expect(
      service.readCredential({
        tenantId: 'tenant-b',
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        expectedCredentialGeneration: 4,
        expectedRestoreGeneration: connector.restoreGeneration,
      }),
    ).rejects.toThrow('Email credential cannot be decrypted');
  });
});

describe('loadEmailCredentialKeyringFromEnv', () => {
  const original = process.env;

  afterEach(() => {
    process.env = original;
  });

  it('loads an explicit current/previous keyring without accepting request input', () => {
    process.env = {
      ...original,
      EMAIL_CREDENTIAL_CURRENT_KEY_ID: 'mail-key-current',
      EMAIL_CREDENTIAL_KEYS_JSON: JSON.stringify(keyring.keys),
    };

    expect(loadEmailCredentialKeyringFromEnv()).toEqual(keyring);
  });

  it.each([
    {},
    { EMAIL_CREDENTIAL_CURRENT_KEY_ID: 'mail-key-current' },
    {
      EMAIL_CREDENTIAL_CURRENT_KEY_ID: 'mail-key-current',
      EMAIL_CREDENTIAL_KEYS_JSON: '{bad-json',
    },
  ])('fails closed for missing or malformed custody configuration', (env) => {
    process.env = { ...original, ...env };
    delete process.env.EMAIL_CREDENTIAL_KEYS_JSON;
    if ('EMAIL_CREDENTIAL_KEYS_JSON' in env) {
      process.env.EMAIL_CREDENTIAL_KEYS_JSON = env.EMAIL_CREDENTIAL_KEYS_JSON;
    }
    if (!('EMAIL_CREDENTIAL_CURRENT_KEY_ID' in env)) {
      delete process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID;
    }

    expect(() => loadEmailCredentialKeyringFromEnv()).toThrow(
      'Email credential custody is not configured',
    );
  });
});
