import { PRIVATE_REPLAY_REDACTED, isKnownNoEffectFailure, isPrivateReplayRedacted } from '../common/idempotency-retention';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { lockActivePortalMembership } from './portal-user-fence';

const PORTAL_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const PORTAL_IDEMPOTENCY_LEASE_MS = 60 * 1000;
const PORTAL_IDEMPOTENCY_HEARTBEAT_MS = 20 * 1000;

export interface PortalIdempotencyContext {
  tenantId: string;
  portalUserId: string;
  key?: string;
  method: string;
  path: string;
  requestBody: unknown;
}

export interface PortalIdempotencyResult<T> {
  response: T;
  replayed: boolean;
}

interface PortalMemoryEntry {
  tenantId: string;
  portalUserId: string;
  keyHash: string;
  method: string;
  path: string;
  requestHash: string;
  statusCode: number;
  responseJson: unknown;
  startedAt: number;
  leaseUntil: number;
  expiresAt: number;
}

@Injectable()
export class PortalIdempotencyService {
  private readonly memory = new Map<string, PortalMemoryEntry>();

  constructor(private readonly prisma: PrismaService) {}

  async run<T>(
    context: PortalIdempotencyContext,
    fn: () => Promise<T>,
  ): Promise<PortalIdempotencyResult<T>> {
    const key = context.key?.trim();
    if (!key) {
      return { response: await fn(), replayed: false };
    }
    if (key.length > 160) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 160 characters or less',
      });
    }

    const keyHash = hash(key);
    const requestHash = hash(stableStringify(context.requestBody));
    const expiresAt = new Date(Date.now() + PORTAL_IDEMPOTENCY_TTL_MS);

    if (!this.prisma.connectionEnabled) {
      return this.runInMemory(context, keyHash, requestHash, expiresAt, fn);
    }

    await this.cleanupDb();
    let reservation: { id: string };
    try {
      reservation = await this.prisma.$transaction(async tx => {
        await lockActivePortalMembership(tx, context.tenantId, context.portalUserId);
        return tx.portalApiIdempotencyKey.create({
        data: {
          tenantId: context.tenantId,
          portalUserId: context.portalUserId,
          keyHash,
          method: context.method,
          path: context.path,
          requestHash,
          statusCode: 0,
          responseJson: Prisma.JsonNull,
          leaseUntil: new Date(Date.now() + PORTAL_IDEMPOTENCY_LEASE_MS),
          expiresAt,
        },
        });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      const existing = await this.prisma.portalApiIdempotencyKey.findUnique({
        where: {
          tenantId_portalUserId_keyHash: {
            tenantId: context.tenantId,
            portalUserId: context.portalUserId,
            keyHash,
          },
        },
      });
      if (!existing) {
        throw error;
      }
      return this.prisma.$transaction(async tx => {
        await lockActivePortalMembership(tx, context.tenantId, context.portalUserId);
        const current = await tx.portalApiIdempotencyKey.findUnique({ where: { id: existing.id } });
        if (!current) throw new ConflictException('Portal response no longer available');
        return this.replayOrConflict<T>(
        {
          method: current.method,
          path: current.path,
          requestHash: current.requestHash,
          statusCode: current.statusCode,
          responseJson: current.responseJson,
        },
        context,
        requestHash,
        );
      });
    }

    const heartbeat = setInterval(() => {
      void this.prisma.portalApiIdempotencyKey
        .updateMany({
          where: { id: reservation.id, statusCode: 0 },
          data: {
            leaseUntil: new Date(Date.now() + PORTAL_IDEMPOTENCY_LEASE_MS),
          },
        })
        .catch(() => undefined);
    }, PORTAL_IDEMPOTENCY_HEARTBEAT_MS);
    heartbeat.unref?.();
    let response: T;
    try {
      response = await fn();
    } catch (error) {
      if (isKnownNoEffectFailure(error)) await this.prisma.portalApiIdempotencyKey.deleteMany({
        where: {
          id: reservation.id,
          statusCode: 0, NOT: { responseJson: { equals: PRIVATE_REPLAY_REDACTED } },
        },
      });
      throw error;
    } finally {
      clearInterval(heartbeat);
    }

    const responseJson = toJson(response);
    await this.prisma.$transaction(async tx => {
      await lockActivePortalMembership(tx, context.tenantId, context.portalUserId);
      const saved = await tx.portalApiIdempotencyKey.updateMany({
      where: { id: reservation.id, statusCode: 0, NOT: { responseJson: { equals: PRIVATE_REPLAY_REDACTED } } },
      data: {
        statusCode: 200,
        responseJson: responseJson as Prisma.InputJsonValue,
        leaseUntil: null,
      },
      });
      if (saved.count !== 1) throw new ConflictException({ code: 'IDEMPOTENCY_RESPONSE_REDACTED', message: 'Response unavailable; do not repeat the mutation' });
    });
    return { response, replayed: false };
  }

  private async runInMemory<T>(
    context: PortalIdempotencyContext,
    keyHash: string,
    requestHash: string,
    expiresAt: Date,
    fn: () => Promise<T>,
  ): Promise<PortalIdempotencyResult<T>> {
    this.cleanupMemory();
    const memoryKey = `${context.tenantId}:${context.portalUserId}:${keyHash}`;
    const existing = this.memory.get(memoryKey);
    if (existing) {
      return this.replayOrConflict<T>(existing, context, requestHash);
    }

    const reservation: PortalMemoryEntry = {
      tenantId: context.tenantId,
      portalUserId: context.portalUserId,
      keyHash,
      method: context.method,
      path: context.path,
      requestHash,
      statusCode: 0,
      responseJson: null,
      startedAt: Date.now(),
      leaseUntil: Date.now() + PORTAL_IDEMPOTENCY_LEASE_MS,
      expiresAt: expiresAt.getTime(),
    };
    this.memory.set(memoryKey, reservation);

    const heartbeat = setInterval(() => {
      if (this.memory.get(memoryKey) === reservation) {
        reservation.leaseUntil = Date.now() + PORTAL_IDEMPOTENCY_LEASE_MS;
      }
    }, PORTAL_IDEMPOTENCY_HEARTBEAT_MS);
    heartbeat.unref?.();
    try {
      const response = await fn();
      if (this.memory.get(memoryKey) === reservation) {
        this.memory.set(memoryKey, {
          ...reservation,
          statusCode: 200,
          responseJson: toJson(response),
        });
      }
      return { response, replayed: false };
    } catch (error) {
      if (isKnownNoEffectFailure(error) && this.memory.get(memoryKey) === reservation) {
        this.memory.delete(memoryKey);
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  private replayOrConflict<T>(
    existing: Pick<
      PortalMemoryEntry,
      'method' | 'path' | 'requestHash' | 'statusCode' | 'responseJson'
    >,
    context: PortalIdempotencyContext,
    requestHash: string,
  ): PortalIdempotencyResult<T> {
    if (
      existing.method !== context.method ||
      existing.path !== context.path ||
      existing.requestHash !== requestHash
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Idempotency-Key was already used for a different request',
        suggestedActions: [
          'use_a_new_idempotency_key',
          'retry_the_original_request',
        ],
      });
    }
    if (existing.statusCode === 0) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
        message: 'The prior operation is still processing or its outcome is unknown. Check the resource; do not repeat the mutation with a new key.',
        suggestedActions: ['retry_later_with_the_same_idempotency_key'],
      });
    }

    if (isPrivateReplayRedacted(existing.responseJson)) throw new ConflictException({
      code: 'IDEMPOTENCY_RESPONSE_REDACTED', message: 'The operation already completed; its private response expired. Do not repeat the mutation.',
      suggestedActions: ['read_current_resource', 'contact_operator_if_outcome_unclear'],
    });
    return { response: existing.responseJson as T, replayed: true };
  }

  private cleanupMemory(): void {
    // Keys are durable business replay fences; a TTL never frees their unique key.
  }

  private async cleanupDb(): Promise<void> {
    // Retention adapters minimize eligible payloads without losing replay fences.
  }

}

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function toJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}
