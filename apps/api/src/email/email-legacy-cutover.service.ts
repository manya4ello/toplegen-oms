import { ConflictException, Injectable } from '@nestjs/common';
import {
  EmailConnectorAliasKind,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  EmailSmtpSecurityMode,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

interface LegacyAliasCandidate {
  kind: EmailConnectorAliasKind;
  value: string;
}

interface LegacyConnectorCandidate {
  legacyKind: 'gmail' | 'smtp_imap';
  legacyId: string;
  provider: EmailConnectorProvider;
  providerTenantId: string;
  providerMailboxId: string;
  canonicalEmail: string;
  displayName: string | null;
  ownerUserId: string;
  ownerLogin: string;
  aliases: LegacyAliasCandidate[];
  existingConnectorId: string | null;
  smtpImapProfile: LegacySmtpImapProfileCandidate | null;
}

interface LegacySmtpImapProfileCandidate {
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  fromName: string;
  fromEmail: string;
  lastReadOkAt: Date | null;
  lastReadErrorAt: Date | null;
  lastReadErrorCode: string | null;
  consecutiveReadErrors: number;
  readPollPaused: boolean;
}

interface ExistingLegacyAlias {
  aliasValue: string;
  connectorId: string;
  kind: EmailConnectorAliasKind;
  connector: {
    provider: EmailConnectorProvider;
    providerTenantId: string;
    providerMailboxId: string;
  };
}

interface LegacyCutoverBlocker {
  code:
    | 'LEGACY_OWNER_MISSING'
    | 'LEGACY_EMAIL_INVALID'
    | 'LEGACY_ALIAS_COLLISION';
  legacyKind: 'gmail' | 'smtp_imap';
  legacyId: string;
  aliasValue?: string;
}

export interface EmailLegacyCutoverDryRun {
  status: 'ready' | 'blocked';
  legacyRows: number;
  smtpImapLegacyRows: number;
  smtpImapActiveSecretRows: number;
  compatibilityReaders: readonly LegacyCompatibilityReader[];
  connectorCandidates: number;
  aliasCandidates: number;
  candidates: LegacyConnectorCandidate[];
  blockers: LegacyCutoverBlocker[];
}

interface LegacyCompatibilityReader {
  file: string;
  symbols: readonly string[];
  purpose: 'inbound_compatibility' | 'outbound_compatibility';
  disableStage: 'U25';
}

// U25 is a forward-only boundary: the inventory remains available for
// evidence, but no legacy compatibility reader is registered in runtime.
const LEGACY_SMTP_IMAP_COMPATIBILITY_READERS: readonly LegacyCompatibilityReader[] =
  [];

@Injectable()
export class EmailLegacyCutoverService {
  constructor(private readonly prisma: PrismaService) {}

  async dryRun(tenantId: string): Promise<EmailLegacyCutoverDryRun> {
    const normalizedTenantId = requireValue(tenantId);
    const [users, gmailRows, smtpRows, connectors, aliases] = await Promise.all(
      [
        this.prisma.authUser.findMany({
          where: { tenantId: normalizedTenantId },
          select: { id: true, login: true, isActive: true },
        }),
        this.prisma.emailConnection.findMany({
          where: { tenantId: normalizedTenantId },
          select: {
            id: true,
            tenantId: true,
            userId: true,
            accountEmail: true,
            displayName: true,
            isActive: true,
          },
        }),
        this.prisma.smtpImapConnection.findMany({
          where: { tenantId: normalizedTenantId },
          select: {
            id: true,
            tenantId: true,
            userId: true,
            fromEmail: true,
            fromName: true,
            smtpHost: true,
            smtpPort: true,
            smtpUser: true,
            imapHost: true,
            imapPort: true,
            imapUser: true,
            lastImapOkAt: true,
            lastImapErrorAt: true,
            lastImapError: true,
            consecutiveImapErrors: true,
            imapPollPaused: true,
            isActive: true,
          },
        }),
        this.prisma.emailConnector.findMany({
          where: { tenantId: normalizedTenantId },
          select: {
            id: true,
            provider: true,
            providerTenantId: true,
            providerMailboxId: true,
          },
        }),
        this.prisma.emailConnectorAlias.findMany({
          where: { tenantId: normalizedTenantId },
          select: {
            aliasValue: true,
            connectorId: true,
            kind: true,
            connector: {
              select: {
                provider: true,
                providerTenantId: true,
                providerMailboxId: true,
              },
            },
          },
        }),
      ],
    );

    const userById = new Map(users.map((user) => [user.id, user] as const));
    const existingConnectorByIdentity = new Map(
      connectors.map(
        (connector) =>
          [
            identityKey(
              connector.provider,
              connector.providerTenantId,
              connector.providerMailboxId,
            ),
            connector.id,
          ] as const,
      ),
    );
    const existingAliasByValue = new Map<string, ExistingLegacyAlias>(
      aliases.map((alias) => [alias.aliasValue, alias] as const),
    );
    const blockers: LegacyCutoverBlocker[] = [];
    const candidates: LegacyConnectorCandidate[] = [];

    for (const row of gmailRows) {
      const owner = userById.get(row.userId);
      if (!owner) {
        blockers.push({
          code: 'LEGACY_OWNER_MISSING',
          legacyKind: 'gmail',
          legacyId: row.id,
        });
        continue;
      }
      const email = safeEmail(row.accountEmail);
      if (!email) {
        blockers.push({
          code: 'LEGACY_EMAIL_INVALID',
          legacyKind: 'gmail',
          legacyId: row.id,
        });
        continue;
      }
      candidates.push(
        candidate({
          legacyKind: 'gmail',
          legacyId: row.id,
          provider: EmailConnectorProvider.GOOGLE,
          canonicalEmail: email,
          displayName: row.displayName,
          ownerUserId: owner.id,
          ownerLogin: owner.login,
          aliases: [
            {
              kind: EmailConnectorAliasKind.LEGACY_GMAIL_ID,
              value: `gmail:${row.id}`,
            },
          ],
          existingConnectorByIdentity,
        }),
      );
    }
    for (const row of smtpRows) {
      const owner = userById.get(row.userId);
      if (!owner) {
        blockers.push({
          code: 'LEGACY_OWNER_MISSING',
          legacyKind: 'smtp_imap',
          legacyId: row.id,
        });
        continue;
      }
      const email = safeEmail(row.fromEmail);
      if (!email) {
        blockers.push({
          code: 'LEGACY_EMAIL_INVALID',
          legacyKind: 'smtp_imap',
          legacyId: row.id,
        });
        continue;
      }
      candidates.push(
        candidate({
          legacyKind: 'smtp_imap',
          legacyId: row.id,
          provider: EmailConnectorProvider.SMTP_IMAP,
          canonicalEmail: email,
          displayName: row.fromName || null,
          ownerUserId: owner.id,
          ownerLogin: owner.login,
          aliases: [
            {
              kind: EmailConnectorAliasKind.LEGACY_SMTP_USER,
              value: `smtp:${row.id}`,
            },
            {
              kind: EmailConnectorAliasKind.LEGACY_SMTP_IMAP_USER,
              value: `smtp-imap:${row.userId}`,
            },
          ],
          smtpImapProfile: {
            smtpHost: row.smtpHost,
            smtpPort: row.smtpPort,
            smtpUser: row.smtpUser,
            imapHost: row.imapHost,
            imapPort: row.imapPort,
            imapUser: row.imapUser,
            fromName: row.fromName,
            fromEmail: email,
            lastReadOkAt: row.lastImapOkAt,
            lastReadErrorAt: row.lastImapErrorAt,
            lastReadErrorCode: row.lastImapError,
            consecutiveReadErrors: row.consecutiveImapErrors,
            readPollPaused: row.imapPollPaused,
          },
          existingConnectorByIdentity,
        }),
      );
    }

    const candidateAliasOwners = new Map<
      string,
      { alias: LegacyAliasCandidate; candidate: LegacyConnectorCandidate }
    >();
    for (const item of candidates) {
      const placeholderConnectorId = item.existingConnectorId;
      let authoritativeAlias: ExistingLegacyAlias | null = null;
      for (const alias of item.aliases) {
        const existing = existingAliasByValue.get(alias.value);
        if (
          existing &&
          (existing.kind !== alias.kind ||
            existing.connector.provider !== item.provider ||
            (authoritativeAlias !== null &&
              (authoritativeAlias.connectorId !== existing.connectorId ||
                !sameExistingAliasIdentity(authoritativeAlias, existing))))
        ) {
          blockers.push({
            code: 'LEGACY_ALIAS_COLLISION',
            legacyKind: item.legacyKind,
            legacyId: item.legacyId,
            aliasValue: alias.value,
          });
          continue;
        }
        if (existing) authoritativeAlias = existing;
      }

      if (authoritativeAlias) {
        if (
          placeholderConnectorId &&
          placeholderConnectorId !== authoritativeAlias.connectorId
        ) {
          blockers.push({
            code: 'LEGACY_ALIAS_COLLISION',
            legacyKind: item.legacyKind,
            legacyId: item.legacyId,
            aliasValue: item.aliases[0]?.value,
          });
        } else {
          // The immutable alias is the durable bridge across OAuth re-binding.
          // Adopt the connector's current provider identity instead of trying to
          // recreate the retired `legacy:*` placeholder identity.
          item.existingConnectorId = authoritativeAlias.connectorId;
          item.providerTenantId = authoritativeAlias.connector.providerTenantId;
          item.providerMailboxId =
            authoritativeAlias.connector.providerMailboxId;
        }
      }

      for (const alias of item.aliases) {
        const other = candidateAliasOwners.get(alias.value);
        if (
          other &&
          (other.alias.kind !== alias.kind ||
            !sameConnectorIdentity(other.candidate, item))
        ) {
          blockers.push({
            code: 'LEGACY_ALIAS_COLLISION',
            legacyKind: item.legacyKind,
            legacyId: item.legacyId,
            aliasValue: alias.value,
          });
          continue;
        }
        candidateAliasOwners.set(alias.value, { alias, candidate: item });
      }
    }

    return {
      status: blockers.length === 0 ? 'ready' : 'blocked',
      legacyRows: gmailRows.length + smtpRows.length,
      smtpImapLegacyRows: smtpRows.length,
      smtpImapActiveSecretRows: smtpRows.filter((row) => row.isActive).length,
      compatibilityReaders: LEGACY_SMTP_IMAP_COMPATIBILITY_READERS,
      connectorCandidates: candidates.length,
      aliasCandidates: candidates.reduce(
        (total, item) => total + item.aliases.length,
        0,
      ),
      candidates,
      blockers,
    };
  }

  async stage(tenantId: string): Promise<{
    status: 'staged';
    connectorsCreated: number;
    connectorsReused: number;
    aliasesCreated: number;
  }> {
    const normalizedTenantId = requireValue(tenantId);
    const inventory = await this.dryRun(normalizedTenantId);
    if (inventory.status !== 'ready') {
      throw new ConflictException({
        code: 'EMAIL_LEGACY_CUTOVER_BLOCKED',
        message:
          'Legacy mailbox metadata cannot be staged until blockers are resolved',
        blockers: inventory.blockers,
      });
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const aliasValues = inventory.candidates.flatMap((item) =>
            item.aliases.map((alias) => alias.value),
          );
          const racedAliases = await tx.emailConnectorAlias.findMany({
            where: {
              tenantId: normalizedTenantId,
              aliasValue: { in: aliasValues },
            },
            select: {
              aliasValue: true,
              connectorId: true,
              kind: true,
              connector: {
                select: {
                  provider: true,
                  providerTenantId: true,
                  providerMailboxId: true,
                },
              },
            },
          });
          const racedByValue = new Map<string, ExistingLegacyAlias>(
            racedAliases.map((alias) => [alias.aliasValue, alias] as const),
          );
          let connectorsCreated = 0;
          let connectorsReused = 0;
          let aliasesCreated = 0;
          for (const item of inventory.candidates) {
            let connectorId = item.existingConnectorId;
            for (const alias of item.aliases) {
              const existing = racedByValue.get(alias.value);
              if (!existing) continue;
              if (connectorId === null) {
                connectorId = existing.connectorId;
                item.providerTenantId = existing.connector.providerTenantId;
                item.providerMailboxId = existing.connector.providerMailboxId;
              }
              assertAliasBinding(existing, alias, item, connectorId);
            }

            if (!connectorId) {
              const existingConnector = await tx.emailConnector.findFirst({
                where: {
                  tenantId: normalizedTenantId,
                  provider: item.provider,
                  providerTenantId: item.providerTenantId,
                  providerMailboxId: item.providerMailboxId,
                },
                select: { id: true },
              });
              connectorId = existingConnector?.id ?? null;
            }
            if (!connectorId) {
              const created = await tx.emailConnector.create({
                data: {
                  tenantId: normalizedTenantId,
                  provider: item.provider,
                  providerTenantId: item.providerTenantId,
                  providerMailboxId: item.providerMailboxId,
                  canonicalEmail: item.canonicalEmail,
                  ownership: EmailConnectorOwnership.PERSONAL,
                  personalOwnerUserId: item.ownerUserId,
                  authorizedByUserId: item.ownerUserId,
                  authorizedByLogin: item.ownerLogin,
                  lifecycle: 'REAUTH_REQUIRED',
                  readHealth: 'BLOCKED',
                  sendHealth: 'BLOCKED',
                  readHealthCode: 'LEGACY_REAUTH_REQUIRED',
                  sendHealthCode: 'LEGACY_REAUTH_REQUIRED',
                },
              });
              connectorId = created.id;
              connectorsCreated += 1;
            } else {
              connectorsReused += 1;
            }

            if (item.smtpImapProfile) {
              const profile = item.smtpImapProfile;
              await tx.emailSmtpImapProfile.upsert({
                where: {
                  tenantId_connectorId: {
                    tenantId: normalizedTenantId,
                    connectorId,
                  },
                },
                create: {
                  tenantId: normalizedTenantId,
                  connectorId,
                  provider: EmailConnectorProvider.SMTP_IMAP,
                  smtpHost: profile.smtpHost,
                  smtpPort: profile.smtpPort,
                  smtpSecurityMode:
                    profile.smtpPort === 465
                      ? EmailSmtpSecurityMode.IMPLICIT_TLS
                      : EmailSmtpSecurityMode.STARTTLS_REQUIRED,
                  smtpUser: profile.smtpUser,
                  imapHost: profile.imapHost,
                  imapPort: profile.imapPort,
                  imapSecurityMode: EmailSmtpSecurityMode.IMPLICIT_TLS,
                  imapUser: profile.imapUser,
                  fromName: profile.fromName,
                  fromEmail: profile.fromEmail,
                  lastReadOkAt: profile.lastReadOkAt,
                  lastReadErrorAt: profile.lastReadErrorAt,
                  lastReadErrorCode: profile.lastReadErrorCode,
                  consecutiveReadErrors: profile.consecutiveReadErrors,
                  readPollPaused: profile.readPollPaused,
                },
                // Never overwrite already-protected metadata during a rerun.
                update: { provider: EmailConnectorProvider.SMTP_IMAP },
              });
            }

            const aliasesToCreate = item.aliases.filter(
              (alias) => !racedByValue.has(alias.value),
            );
            if (aliasesToCreate.length > 0) {
              const created = await tx.emailConnectorAlias.createMany({
                data: aliasesToCreate.map((alias) => ({
                  tenantId: normalizedTenantId,
                  connectorId,
                  kind: alias.kind,
                  aliasValue: alias.value,
                })),
                skipDuplicates: true,
              });
              aliasesCreated += created.count;
            }

            const reconciledAliases = await tx.emailConnectorAlias.findMany({
              where: {
                tenantId: normalizedTenantId,
                aliasValue: { in: item.aliases.map((alias) => alias.value) },
              },
              select: {
                aliasValue: true,
                connectorId: true,
                kind: true,
                connector: {
                  select: {
                    provider: true,
                    providerTenantId: true,
                    providerMailboxId: true,
                  },
                },
              },
            });
            const reconciledByValue = new Map<string, ExistingLegacyAlias>(
              reconciledAliases.map((alias) => [alias.aliasValue, alias]),
            );
            for (const alias of item.aliases) {
              const reconciled = reconciledByValue.get(alias.value);
              if (!reconciled) {
                throw aliasRace(alias.value);
              }
              assertAliasBinding(reconciled, alias, item, connectorId);
            }
          }
          return {
            status: 'staged' as const,
            connectorsCreated,
            connectorsReused,
            aliasesCreated,
          };
        });
      } catch (error) {
        if (attempt === 0 && isNativeIdentityConflict(error)) continue;
        throw error;
      }
    }
    throw new ConflictException({
      code: 'EMAIL_LEGACY_NATIVE_IDENTITY_RACE',
      message: 'A legacy mailbox connector could not be reconciled',
    });
  }
}

function assertAliasBinding(
  existing: ExistingLegacyAlias,
  alias: LegacyAliasCandidate,
  item: LegacyConnectorCandidate,
  connectorId: string | null,
): void {
  if (
    existing.kind !== alias.kind ||
    existing.connector.provider !== item.provider ||
    existing.connector.providerTenantId !== item.providerTenantId ||
    existing.connector.providerMailboxId !== item.providerMailboxId ||
    (connectorId !== null && existing.connectorId !== connectorId)
  ) {
    throw aliasRace(alias.value);
  }
}

function aliasRace(aliasValue: string): ConflictException {
  return new ConflictException({
    code: 'EMAIL_LEGACY_ALIAS_RACE',
    message: 'A legacy mailbox alias changed during staging',
    aliasValue,
  });
}

function isNativeIdentityConflict(error: unknown): boolean {
  if (!(error instanceof Error) && (typeof error !== 'object' || !error)) {
    return false;
  }
  const candidate = error as {
    code?: unknown;
    meta?: { modelName?: unknown; target?: unknown };
  };
  if (candidate.code !== 'P2002') return false;
  if (candidate.meta?.modelName === 'EmailConnector') return true;
  const target = JSON.stringify(candidate.meta?.target ?? '');
  return (
    target.includes('email_connectors_native_identity_key') ||
    (target.includes('tenantId') &&
      target.includes('provider') &&
      target.includes('providerTenantId') &&
      target.includes('providerMailboxId'))
  );
}

function candidate(input: {
  legacyKind: LegacyConnectorCandidate['legacyKind'];
  legacyId: string;
  provider: EmailConnectorProvider;
  canonicalEmail: string;
  displayName: string | null;
  ownerUserId: string;
  ownerLogin: string;
  aliases: LegacyAliasCandidate[];
  smtpImapProfile?: LegacySmtpImapProfileCandidate;
  existingConnectorByIdentity: Map<string, string>;
}): LegacyConnectorCandidate {
  const providerTenantId = 'legacy';
  const providerMailboxId = `legacy:${input.legacyKind}:${input.legacyId}`;
  return {
    legacyKind: input.legacyKind,
    legacyId: input.legacyId,
    provider: input.provider,
    providerTenantId,
    providerMailboxId,
    canonicalEmail: input.canonicalEmail,
    displayName: input.displayName,
    ownerUserId: input.ownerUserId,
    ownerLogin: input.ownerLogin,
    aliases: input.aliases,
    smtpImapProfile: input.smtpImapProfile ?? null,
    existingConnectorId:
      input.existingConnectorByIdentity.get(
        identityKey(input.provider, providerTenantId, providerMailboxId),
      ) ?? null,
  };
}

function identityKey(
  provider: EmailConnectorProvider,
  providerTenantId: string,
  providerMailboxId: string,
): string {
  return `${provider}\u0000${providerTenantId}\u0000${providerMailboxId}`;
}

function sameConnectorIdentity(
  left: LegacyConnectorCandidate,
  right: LegacyConnectorCandidate,
): boolean {
  return (
    left.provider === right.provider &&
    left.providerTenantId === right.providerTenantId &&
    left.providerMailboxId === right.providerMailboxId
  );
}

function sameExistingAliasIdentity(
  left: ExistingLegacyAlias,
  right: ExistingLegacyAlias,
): boolean {
  return (
    left.connector.provider === right.connector.provider &&
    left.connector.providerTenantId === right.connector.providerTenantId &&
    left.connector.providerMailboxId === right.connector.providerMailboxId
  );
}

function safeEmail(value: string): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(normalized)
    ? normalized
    : null;
}

function requireValue(value: string): string {
  const normalized = value?.trim();
  const hasControlCharacter = normalized
    ? Array.from(normalized).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 31 || code === 127;
      })
    : false;
  if (!normalized || normalized.length > 256 || hasControlCharacter) {
    throw new ConflictException('Tenant identity is invalid');
  }
  return normalized;
}
