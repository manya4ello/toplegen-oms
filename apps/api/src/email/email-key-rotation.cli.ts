import { PrismaClient } from '@prisma/client';
import {
  decryptEmailCredential,
  encryptEmailCredential,
  type EmailCredentialKeyring,
} from './email-credential-envelope';
import { loadEmailCredentialKeyringFromEnv } from './email-credential-vault.service';

type RotationPrisma = Pick<PrismaClient, 'emailConnectorCredential'>;

export async function rotateActiveEmailCredentials(
  prisma: RotationPrisma,
  keyring: EmailCredentialKeyring,
): Promise<{
  examined: number;
  rotated: number;
  remaining: 0;
  currentKeyId: string;
}> {
  const rows = await prisma.emailConnectorCredential.findMany({
    where: { retiredAt: null },
    include: { connector: { select: { provider: true } } },
    orderBy: { id: 'asc' },
  });
  let rotated = 0;
  for (const row of rows) {
    if (row.keyId === keyring.currentKeyId) continue;
    const context = {
      tenantId: row.tenantId,
      connectorId: row.connectorId,
      provider: row.connector.provider,
      credentialType: row.credentialType,
      purpose: row.purpose,
    };
    const value = decryptEmailCredential(row.envelope, context, keyring);
    const envelope = encryptEmailCredential(value, context, keyring);
    const updated = await prisma.emailConnectorCredential.updateMany({
      where: {
        id: row.id,
        keyId: row.keyId,
        envelope: row.envelope,
        retiredAt: null,
      },
      data: {
        envelope,
        envelopeVersion: 1,
        keyId: keyring.currentKeyId,
      },
    });
    if (updated.count !== 1) {
      throw new Error('Email credential changed during key rotation');
    }
    rotated += 1;
  }
  const remaining = await prisma.emailConnectorCredential.count({
    where: { retiredAt: null, keyId: { not: keyring.currentKeyId } },
  });
  if (remaining !== 0) {
    throw new Error('Email credential key rotation is incomplete');
  }
  return {
    examined: rows.length,
    rotated,
    remaining: 0,
    currentKeyId: keyring.currentKeyId,
  };
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const result = await rotateActiveEmailCredentials(
      prisma,
      loadEmailCredentialKeyringFromEnv(),
    );
    console.log(
      `[email-key-rotation] verified currentKeyId=${result.currentKeyId} examined=${result.examined} rotated=${result.rotated} remaining=${result.remaining}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[email-key-rotation] FAILED: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
