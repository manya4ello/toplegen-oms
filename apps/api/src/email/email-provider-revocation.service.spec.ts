import {
  EmailConnectorHealth,
  EmailConnectorLifecycle,
  EmailConnectorOwnership,
  EmailConnectorProvider,
} from '@prisma/client';
import {
  decryptEmailCredential,
  encryptEmailCredential,
  type EmailCredentialKeyring,
} from './email-credential-envelope';
import { EmailProviderRevocationService } from './email-provider-revocation.service';

const now = new Date('2026-07-19T03:00:00.000Z');
const keyring: EmailCredentialKeyring = {
  currentKeyId: 'mail-key-1',
  keys: {
    'mail-key-1': Buffer.alloc(32, 7).toString('base64'),
  },
};

function connector(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    provider: EmailConnectorProvider.GOOGLE,
    providerTenantId: '',
    providerSubject: 'subject',
    providerMailboxId: 'mailbox',
    canonicalEmail: 'automation@example.test',
    verifiedAliases: [],
    oauthCapability: 'READ_SEND',
    ownership: EmailConnectorOwnership.PERSONAL,
    personalOwnerUserId: '33333333-3333-4333-8333-333333333333',
    authorizedByUserId: '33333333-3333-4333-8333-333333333333',
    authorizedByLogin: 'automation@example.test',
    lifecycle: EmailConnectorLifecycle.ACTIVE,
    readHealth: EmailConnectorHealth.HEALTHY,
    sendHealth: EmailConnectorHealth.HEALTHY,
    readHealthCode: null,
    sendHealthCode: null,
    credentialGeneration: 4,
    lifecycleGeneration: 5,
    restoreGeneration: BigInt(6),
    revocationAttemptCount: 0,
    revocationNextAttemptAt: now,
    revocationExpiresAt: new Date(now.getTime() + 60 * 60 * 1_000),
    revocationFailureCode: null,
    disconnectedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function harness(inputConnector = connector()) {
  const emailConnectorUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const tx = {
    emailConnector: {
      findMany: jest.fn().mockResolvedValue([inputConnector]),
      updateMany: emailConnectorUpdateMany,
    },
    emailConnectorCredential: {
      findFirst: jest.fn(),
      upsert: jest.fn().mockResolvedValue({ id: 'escrow-row' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    emailSyncCheckpoint: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    ...tx,
    connectionEnabled: true,
    $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const vault = {
    readCredential: jest.fn().mockResolvedValue({ token: 'refresh-token' }),
  };
  const provider = {
    revokeGoogle: jest.fn().mockResolvedValue(undefined),
  };
  const service = new EmailProviderRevocationService(
    prisma as never,
    vault as never,
    { getKeyring: () => keyring },
    provider,
  );
  return { service, prisma, tx, vault, provider };
}

describe('EmailProviderRevocationService', () => {
  it('re-wraps only the Google refresh token as bounded revocation escrow', async () => {
    const current = connector();
    const { service, tx } = harness(current);
    tx.emailConnectorCredential.findFirst.mockResolvedValue({
      id: 'refresh-row',
      credentialType: 'oauth_token',
      purpose: 'refresh_token',
      envelope: encryptEmailCredential(
        { token: 'refresh-token' },
        {
          tenantId: current.tenantId,
          connectorId: current.id,
          provider: current.provider,
          credentialType: 'oauth_token',
          purpose: 'refresh_token',
        },
        keyring,
      ),
    });

    await expect(
      service.prepareGoogleDisconnect(tx as never, current as never, now),
    ).resolves.toEqual({ count: 1, lifecycle: 'REVOCATION_PENDING' });

    const escrowCreate = tx.emailConnectorCredential.upsert.mock.calls[0][0]
      .create;
    expect(
      decryptEmailCredential(
        escrowCreate.envelope,
        {
          tenantId: current.tenantId,
          connectorId: current.id,
          provider: current.provider,
          credentialType: 'oauth_token',
          purpose: 'revocation_escrow',
        },
        keyring,
      ),
    ).toEqual({ token: 'refresh-token' });
    expect(tx.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lifecycle: 'REVOCATION_PENDING',
          credentialGeneration: 5,
          lifecycleGeneration: 6,
          revocationAttemptCount: 0,
        }),
      }),
    );
    expect(tx.emailConnectorCredential.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { not: 'escrow-row' } }),
        data: expect.objectContaining({ envelope: '', keyId: 'erased' }),
      }),
    );
  });

  it('revokes a due Google grant once, erases escrow, and disconnects', async () => {
    const pending = connector({
      lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
    });
    const { service, tx, vault, provider } = harness(pending);

    await expect(service.processDueJobs(now)).resolves.toEqual({
      processed: 1,
      succeeded: 1,
      manualActionRequired: 0,
      pending: 0,
    });
    expect(vault.readCredential).toHaveBeenCalledWith({
      tenantId: pending.tenantId,
      connectorId: pending.id,
      provider: EmailConnectorProvider.GOOGLE,
      credentialType: 'oauth_token',
      purpose: 'revocation_escrow',
      expectedCredentialGeneration: 4,
      expectedRestoreGeneration: BigInt(6),
    });
    expect(provider.revokeGoogle).toHaveBeenCalledTimes(1);
    expect(tx.emailConnector.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restoreGeneration: BigInt(6) }),
        data: expect.objectContaining({ lifecycle: 'DISCONNECTED' }),
      }),
    );
    expect(tx.emailConnectorCredential.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ envelope: '', keyId: 'erased' }),
      }),
    );
  });

  it('escalates the third provider failure and destroys retry escrow', async () => {
    const pending = connector({
      lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
      revocationAttemptCount: 2,
    });
    const { service, tx, provider } = harness(pending);
    provider.revokeGoogle.mockRejectedValue(new Error('provider outage'));

    await expect(service.processDueJobs(now)).resolves.toEqual({
      processed: 1,
      succeeded: 0,
      manualActionRequired: 1,
      pending: 0,
    });
    expect(tx.emailConnector.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lifecycle: 'MANUAL_ACTION_REQUIRED',
          revocationFailureCode: 'PROVIDER_REVOCATION_FAILED',
        }),
      }),
    );
    expect(tx.emailConnectorCredential.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ envelope: '', keyId: 'erased' }),
      }),
    );
  });
});
