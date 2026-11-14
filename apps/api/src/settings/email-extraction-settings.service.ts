import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';

export const EMAIL_EXTRACTION_SETTINGS_KEY = 'inbox.extraction.matching';

export interface EmailExtractionPolicy {
  schemaVersion: 1;
  revision: number;
  confidenceThreshold: number;
  /** Canonical, case-insensitive literals; never executable regex or wildcards. */
  falseSkuPatterns: string[];
}

export interface EmailExtractionPolicySnapshot extends EmailExtractionPolicy {
  policyHash: string;
  patternsHash: string;
}

function exactObject(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function validateValues(threshold: unknown, patterns: unknown) {
  if (
    typeof threshold !== 'number' ||
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    threshold > 1
  ) {
    throw new BadRequestException(
      'confidenceThreshold must be a finite number in [0,1]',
    );
  }
  if (!Array.isArray(patterns) || patterns.length > 50) {
    throw new BadRequestException(
      'falseSkuPatterns must contain at most 50 literal strings',
    );
  }
  let total = 0;
  const normalized = patterns.map((pattern: unknown) => {
    if (typeof pattern !== 'string')
      throw new BadRequestException(
        'Each false SKU pattern must be a literal string',
      );
    const literal = pattern
      .normalize('NFC')
      .trim()
      .toLowerCase()
      .normalize('NFC');
    const length = Array.from(literal).length;
    total += length;
    if (length === 0 || length > 160 || total > 8_000) {
      throw new BadRequestException(
        'Literal patterns must be nonempty, at most 160 code points each and 8000 combined',
      );
    }
    return literal;
  });
  return {
    confidenceThreshold: threshold,
    falseSkuPatterns: [...new Set(normalized)].sort(),
  };
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function snapshot(
  policy: EmailExtractionPolicy,
): EmailExtractionPolicySnapshot {
  return {
    ...policy,
    policyHash: hash(policy),
    patternsHash: hash(policy.falseSkuPatterns),
  };
}

function policyUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'EMAIL_EXTRACTION_POLICY_UNAVAILABLE',
    message: 'Email extraction matching policy is unavailable',
  });
}

@Injectable()
export class EmailExtractionSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly audit: AuditService,
  ) {}

  async getPolicy(actor?: AuthUser): Promise<EmailExtractionPolicySnapshot> {
    const tenantId = this.tenantId(actor);
    return this.readPolicy(this.prisma, tenantId);
  }

  async updatePolicy(
    body: unknown,
    actor: AuthUser,
  ): Promise<EmailExtractionPolicySnapshot> {
    const tenantId = this.tenantId(actor);
    if (
      !exactObject(body, [
        'expectedPolicyHash',
        'confidenceThreshold',
        'falseSkuPatterns',
      ]) ||
      typeof body.expectedPolicyHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(body.expectedPolicyHash)
    ) {
      throw new BadRequestException(
        'Expected an observed policy hash, confidenceThreshold and falseSkuPatterns only',
      );
    }
    const values = validateValues(
      body.confidenceThreshold,
      body.falseSkuPatterns,
    );
    const result = await this.prisma.$transaction(async (tx) => {
      // A row lock cannot fence the first insert. This tenant/key lock covers
      // both absent and existing rows, and releases with commit or rollback.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([tenantId, EMAIL_EXTRACTION_SETTINGS_KEY])}, 0))`;
      const current = await this.readPolicy(tx, tenantId);
      if (current.policyHash !== body.expectedPolicyHash) {
        throw new ConflictException({
          code: 'EMAIL_EXTRACTION_POLICY_CONFLICT',
          message: 'Email extraction settings changed; reload before saving',
        });
      }
      if (current.revision >= Number.MAX_SAFE_INTEGER)
        throw policyUnavailable();
      const policy: EmailExtractionPolicy = {
        schemaVersion: 1,
        revision: current.revision + 1,
        ...values,
      };
      const next = snapshot(policy);
      const value = JSON.stringify(policy);
      await tx.systemSettings.upsert({
        where: {
          tenantId_key: { tenantId, key: EMAIL_EXTRACTION_SETTINGS_KEY },
        },
        create: { tenantId, key: EMAIL_EXTRACTION_SETTINGS_KEY, value },
        update: { value },
      });
      const event = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'settings.email_extraction_updated',
          entityType: 'system_settings',
          entityLabel: EMAIL_EXTRACTION_SETTINGS_KEY,
          detail: {
            schemaVersion: next.schemaVersion,
            previousRevision: current.revision,
            revision: next.revision,
            previousPolicyHash: current.policyHash,
            policyHash: next.policyHash,
            confidenceThreshold: next.confidenceThreshold,
            patternsHash: next.patternsHash,
            patternCount: next.falseSkuPatterns.length,
          },
        },
        randomUUID(),
        tx,
      );
      return { next, event };
    });
    this.audit.rememberEvent(result.event);
    return result.next;
  }

  private tenantId(actor?: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor && actor.tenantId !== tenantId)
      throw new ForbiddenException(
        'Actor does not belong to the active tenant',
      );
    if (!this.prisma.connectionEnabled) throw policyUnavailable();
    return tenantId;
  }

  private async readPolicy(
    client: PrismaService | Prisma.TransactionClient,
    tenantId: string,
  ): Promise<EmailExtractionPolicySnapshot> {
    const row = await client.systemSettings.findUnique({
      where: { tenantId_key: { tenantId, key: EMAIL_EXTRACTION_SETTINGS_KEY } },
    });
    if (!row)
      return snapshot({
        schemaVersion: 1,
        revision: 0,
        confidenceThreshold: 0.8,
        falseSkuPatterns: [],
      });
    try {
      const persisted: unknown = JSON.parse(row.value);
      if (
        !exactObject(persisted, [
          'schemaVersion',
          'revision',
          'confidenceThreshold',
          'falseSkuPatterns',
        ]) ||
        persisted.schemaVersion !== 1 ||
        !Number.isSafeInteger(persisted.revision) ||
        (persisted.revision as number) < 1
      ) {
        throw policyUnavailable();
      }
      const values = validateValues(
        persisted.confidenceThreshold,
        persisted.falseSkuPatterns,
      );
      if (
        JSON.stringify(values.falseSkuPatterns) !==
        JSON.stringify(persisted.falseSkuPatterns)
      )
        throw policyUnavailable();
      return snapshot({
        schemaVersion: 1,
        revision: persisted.revision as number,
        ...values,
      });
    } catch {
      // A corrupt row is not equivalent to an absent row or an empty blacklist.
      throw policyUnavailable();
    }
  }
}
