import { PRIVATE_REPLAY_REDACTED, isKnownNoEffectFailure, isPrivateReplayRedacted } from './idempotency-retention';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_LEASE_MS = 60 * 1000;
const IDEMPOTENCY_HEARTBEAT_MS = 20 * 1000;

export interface IdempotencyContext {
  tenantId: string;
  userId: string;
  key?: string;
  method: string;
  path: string;
  requestBody: unknown;
}

export interface IdempotencyResult<T> {
  response: T;
  replayed: boolean;
}

interface MemoryEntry {
  tenantId: string;
  userId: string;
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
export class IdempotencyService {
  private readonly memory = new Map<string, MemoryEntry>();

  constructor(private readonly prisma: PrismaService) {}

  async run<T>(
    context: IdempotencyContext,
    fn: () => Promise<T>,
  ): Promise<IdempotencyResult<T>> {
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
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);

    if (!this.prisma.connectionEnabled) {
      return this.runInMemory(context, keyHash, requestHash, expiresAt, fn);
    }

    await this.cleanupDb();
    let reservation: { id: string };
    try {
      reservation = await this.prisma.apiIdempotencyKey.create({
        data: {
          tenantId: context.tenantId,
          userId: context.userId,
          keyHash,
          method: context.method,
          path: context.path,
          requestHash,
          statusCode: 0,
          responseJson: Prisma.JsonNull,
          leaseUntil: new Date(Date.now() + IDEMPOTENCY_LEASE_MS),
          expiresAt,
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      const existing = await this.prisma.apiIdempotencyKey.findUnique({
        where: {
          tenantId_userId_keyHash: {
            tenantId: context.tenantId,
            userId: context.userId,
            keyHash,
          },
        },
      });
      if (!existing) {
        throw error;
      }
      return this.replayOrConflict<T>(
        {
          method: existing.method,
          path: existing.path,
          requestHash: existing.requestHash,
          statusCode: existing.statusCode,
          responseJson: existing.responseJson,
        },
        context,
        requestHash,
      );
    }

    const heartbeat = setInterval(() => {
      void this.prisma.apiIdempotencyKey
        .updateMany({
          where: { id: reservation.id, statusCode: 0 },
          data: { leaseUntil: new Date(Date.now() + IDEMPOTENCY_LEASE_MS) },
        })
        .catch(() => undefined);
    }, IDEMPOTENCY_HEARTBEAT_MS);
    heartbeat.unref?.();
    let response: T;
    try {
      response = await fn();
    } catch (error) {
      if (isKnownNoEffectFailure(error)) await this.prisma.apiIdempotencyKey.deleteMany({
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
    const saved = await this.prisma.apiIdempotencyKey.updateMany({
      where: { id: reservation.id, statusCode: 0, NOT: { responseJson: { equals: PRIVATE_REPLAY_REDACTED } } },
      data: {
        statusCode: 200,
        responseJson: responseJson as Prisma.InputJsonValue,
        leaseUntil: null,
      },
    });
    if (saved.count !== 1) throw new ConflictException({ code: 'IDEMPOTENCY_RESPONSE_REDACTED', message: 'Response unavailable; do not repeat the mutation' });
    return { response, replayed: false };
  }

  private async runInMemory<T>(
    context: IdempotencyContext,
    keyHash: string,
    requestHash: string,
    expiresAt: Date,
    fn: () => Promise<T>,
  ): Promise<IdempotencyResult<T>> {
    this.cleanupMemory();
    const memoryKey = `${context.tenantId}:${context.userId}:${keyHash}`;
    const existing = this.memory.get(memoryKey);
    if (existing) {
      return this.replayOrConflict<T>(existing, context, requestHash);
    }

    const reservation: MemoryEntry = {
      tenantId: context.tenantId,
      userId: context.userId,
      keyHash,
      method: context.method,
      path: context.path,
      requestHash,
      statusCode: 0,
      responseJson: null,
      startedAt: Date.now(),
      leaseUntil: Date.now() + IDEMPOTENCY_LEASE_MS,
      expiresAt: expiresAt.getTime(),
    };
    this.memory.set(memoryKey, reservation);

    const heartbeat = setInterval(() => {
      if (this.memory.get(memoryKey) === reservation) {
        reservation.leaseUntil = Date.now() + IDEMPOTENCY_LEASE_MS;
      }
    }, IDEMPOTENCY_HEARTBEAT_MS);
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
      MemoryEntry,
      'method' | 'path' | 'requestHash' | 'statusCode' | 'responseJson'
    >,
    context: IdempotencyContext,
    requestHash: string,
  ): IdempotencyResult<T> {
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

export function stableStringify(value: unknown): string {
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
