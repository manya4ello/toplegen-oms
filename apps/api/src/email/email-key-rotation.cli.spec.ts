import { encryptEmailCredential } from './email-credential-envelope';
import { rotateActiveEmailCredentials } from './email-key-rotation.cli';

const context = {
  tenantId: 'tenant-a',
  connectorId: '11111111-1111-4111-8111-111111111111',
  provider: 'GOOGLE',
  credentialType: 'oauth_token',
  purpose: 'refresh_token',
};
const oldKey = Buffer.alloc(32, 3).toString('base64');
const newKey = Buffer.alloc(32, 9).toString('base64');
const keyring = {
  currentKeyId: 'mail-key-2',
  keys: { 'mail-key-1': oldKey, 'mail-key-2': newKey },
};

describe('email credential key rotation CLI', () => {
  it('rewraps previous-key credentials under the current key without plaintext output', async () => {
    const row = {
      id: 'credential-a',
      ...context,
      keyId: 'mail-key-1',
      envelope: encryptEmailCredential(
        { token: 'must-remain-secret' },
        context,
        { currentKeyId: 'mail-key-1', keys: { 'mail-key-1': oldKey } },
      ),
      connector: { provider: 'GOOGLE' },
    };
    const prisma = {
      emailConnectorCredential: {
        findMany: jest.fn().mockResolvedValue([row]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
    };

    await expect(
      rotateActiveEmailCredentials(prisma, keyring),
    ).resolves.toEqual({
      examined: 1,
      rotated: 1,
      remaining: 0,
      currentKeyId: 'mail-key-2',
    });
    const update = prisma.emailConnectorCredential.updateMany.mock.calls[0][0];
    expect(update.data.keyId).toBe('mail-key-2');
    expect(update.data.envelope).not.toContain('must-remain-secret');
  });

  it('fails closed on concurrent changes or missing previous keys', async () => {
    const row = {
      id: 'credential-a',
      ...context,
      keyId: 'mail-key-1',
      envelope: 'v1.invalid',
      connector: { provider: 'GOOGLE' },
    };
    const prisma = {
      emailConnectorCredential: {
        findMany: jest.fn().mockResolvedValue([row]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        count: jest.fn().mockResolvedValue(1),
      },
    };

    await expect(
      rotateActiveEmailCredentials(prisma, {
        currentKeyId: 'mail-key-2',
        keys: { 'mail-key-2': newKey },
      }),
    ).rejects.toThrow('Email credential cannot be decrypted');
  });
});
