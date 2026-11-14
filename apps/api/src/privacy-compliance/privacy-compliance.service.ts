import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PiiErasureService } from '../pii-erasure/pii-erasure.service';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import type {
  CreateDsarDto,
  DsarDto,
  DsarStatus,
  UpdateDsarDto,
} from './privacy-compliance.types';

const GDPR_RESPONSE_DAYS = 30;

@Injectable()
export class PrivacyComplianceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly piiErasureService: PiiErasureService,
  ) {}

  async createRequest(
    tenantId: string,
    dto: CreateDsarDto,
    _actor: AuthUser,
  ): Promise<DsarDto> {
    const dueAt = new Date();
    dueAt.setDate(dueAt.getDate() + GDPR_RESPONSE_DAYS);

    const record = await this.prisma.dataSubjectRequest.create({
      data: {
        tenantId,
        requestType: dto.requestType,
        subjectEmail: dto.subjectEmail,
        subjectName: dto.subjectName ?? null,
        status: 'pending',
        dueAt,
        notesJson: dto.notes ? { text: dto.notes } : undefined,
      },
    });

    return this.toDto(record);
  }

  async listRequests(
    tenantId: string,
    status?: DsarStatus,
  ): Promise<DsarDto[]> {
    const records = await this.prisma.dataSubjectRequest.findMany({
      where: {
        tenantId,
        ...(status ? { status } : {}),
      },
      orderBy: { requestedAt: 'desc' },
    });

    return records.map((r) => this.toDto(r));
  }

  async getRequest(tenantId: string, id: string): Promise<DsarDto> {
    const record = await this.prisma.dataSubjectRequest.findFirst({
      where: { id, tenantId },
    });

    if (!record) {
      throw new NotFoundException(`DSAR request ${id} not found`);
    }

    return this.toDto(record);
  }

  async updateRequest(
    tenantId: string,
    id: string,
    dto: UpdateDsarDto,
    _actor: AuthUser,
  ): Promise<DsarDto> {
    const existing = await this.getRequest(tenantId, id);

    // If transitioning TO completed — set timestamp. If transitioning AWAY from completed — clear it.
    const completedAt =
      dto.status === 'completed' ? new Date()
      : dto.status !== undefined ? null
      : undefined;

    const notesUpdate =
      dto.notes !== undefined ? { notesJson: { text: dto.notes } } : {};

    const updateResult = await this.prisma.dataSubjectRequest.updateMany({
      where: { id, tenantId },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.assignedTo !== undefined ? { assignedTo: dto.assignedTo } : {}),
        ...(dto.dueAt ? { dueAt: new Date(dto.dueAt) } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
        ...notesUpdate,
      },
    });
    if (updateResult.count === 0) throw new NotFoundException('Request not found');
    const record = await this.prisma.dataSubjectRequest.findFirstOrThrow({ where: { id, tenantId } });

    // When an erasure DSAR is completed, automatically create a PII erasure job
    if (dto.status === 'completed' && existing.requestType === 'erasure') {
      try {
        // Guard: only one job per DSAR — idempotent if called multiple times
        const alreadyExists = await this.prisma.dataErasureJob.findFirst({
          where: { dsarId: existing.id, tenantId },
          select: { id: true },
        });

        if (!alreadyExists) {
          const systemActor: AuthUser = {
            id: 'system',
            login: 'system',
            displayName: 'System',
            roles: [] as string[],
            permissions: [] as PermissionCode[],
            tenantId,
          };
          await this.piiErasureService.createJob(
            tenantId,
            { targetEmail: existing.subjectEmail, dsarId: existing.id },
            systemActor,
          );
        }
      } catch (e) {
        // Non-blocking: erasure job creation failure must not fail the DSAR update
        console.warn(
          '[privacy-compliance] Failed to auto-create erasure job for DSAR',
          existing.id,
          e,
        );
      }
    }

    return this.toDto(record);
  }

  private toDto(record: {
    id: string;
    tenantId: string;
    requestType: string;
    subjectEmail: string;
    subjectName: string | null;
    status: string;
    requestedAt: Date;
    dueAt: Date | null;
    completedAt: Date | null;
    assignedTo: string | null;
    notesJson: unknown;
    createdAt: Date;
    updatedAt: Date;
  }): DsarDto {
    return {
      id: record.id,
      tenantId: record.tenantId,
      requestType: record.requestType as DsarDto['requestType'],
      subjectEmail: record.subjectEmail,
      subjectName: record.subjectName ?? undefined,
      status: record.status as DsarDto['status'],
      requestedAt: record.requestedAt.toISOString(),
      dueAt: record.dueAt?.toISOString(),
      completedAt: record.completedAt?.toISOString(),
      assignedTo: record.assignedTo ?? undefined,
      notesJson: record.notesJson ?? undefined,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
