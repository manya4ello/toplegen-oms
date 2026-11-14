import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';
import type {
  CreateIncidentDto,
  UpdateIncidentDto,
  SecurityIncidentDto,
  IncidentSeverity,
  IncidentStatus,
} from './security-compliance.types';

const HOURS_72_MS = 72 * 60 * 60 * 1000;

function toDto(record: {
  id: string;
  tenantId: string;
  title: string;
  severity: string;
  status: string;
  detectedAt: Date;
  containedAt: Date | null;
  resolvedAt: Date | null;
  regulatorNotificationDueAt: Date | null;
  gdpr72hDeadlineAt: Date | null;
  isIsraeliSevereIncident: boolean;
  affectedDataTypes: string[];
  affectedTenants: string[];
  notesJson: unknown;
  createdAt: Date;
  updatedAt: Date;
}): SecurityIncidentDto {
  return {
    id: record.id,
    tenantId: record.tenantId,
    title: record.title,
    severity: record.severity as IncidentSeverity,
    status: record.status as IncidentStatus,
    detectedAt: record.detectedAt.toISOString(),
    containedAt: record.containedAt?.toISOString(),
    resolvedAt: record.resolvedAt?.toISOString(),
    regulatorNotificationDueAt: record.regulatorNotificationDueAt?.toISOString(),
    gdpr72hDeadlineAt: record.gdpr72hDeadlineAt?.toISOString(),
    isIsraeliSevereIncident: record.isIsraeliSevereIncident,
    affectedDataTypes: record.affectedDataTypes,
    affectedTenants: record.affectedTenants,
    notesJson: record.notesJson ?? undefined,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

@Injectable()
export class SecurityComplianceService {
  constructor(private readonly prisma: PrismaService) {}

  async createIncident(
    tenantId: string,
    dto: CreateIncidentDto,
    _actor: AuthUser,
  ): Promise<SecurityIncidentDto> {
    const detectedAt = new Date(dto.detectedAt);
    // GDPR Art.33 72h obligation applies only when personal data is involved
    const involvesPersonalData = (dto.affectedDataTypes ?? []).length > 0;
    const gdpr72hDeadlineAt = involvesPersonalData
      ? new Date(detectedAt.getTime() + HOURS_72_MS)
      : undefined;

    const regulatorNotificationDueAt = dto.isIsraeliSevereIncident
      ? new Date(detectedAt.getTime() + HOURS_72_MS)
      : undefined;

    const notesJson = dto.notes ? { text: dto.notes } : undefined;

    const record = await this.prisma.securityIncident.create({
      data: {
        tenantId,
        title: dto.title,
        severity: dto.severity,
        detectedAt,
        gdpr72hDeadlineAt,
        regulatorNotificationDueAt,
        isIsraeliSevereIncident: dto.isIsraeliSevereIncident ?? false,
        affectedDataTypes: dto.affectedDataTypes ?? [],
        notesJson,
      },
    });

    return toDto(record);
  }

  async listIncidents(
    tenantId: string,
    status?: IncidentStatus,
  ): Promise<SecurityIncidentDto[]> {
    const records = await this.prisma.securityIncident.findMany({
      where: {
        tenantId,
        ...(status ? { status } : {}),
      },
      orderBy: { detectedAt: 'desc' },
    });

    return records.map(toDto);
  }

  async getIncident(tenantId: string, id: string): Promise<SecurityIncidentDto> {
    const record = await this.prisma.securityIncident.findFirst({
      where: { id, tenantId },
    });

    if (!record) {
      throw new NotFoundException(`Security incident ${id} not found`);
    }

    return toDto(record);
  }

  async updateIncident(
    tenantId: string,
    id: string,
    dto: UpdateIncidentDto,
    _actor: AuthUser,
  ): Promise<SecurityIncidentDto> {
    // Ensure the record exists and belongs to this tenant
    await this.getIncident(tenantId, id);

    const notesJson = dto.notes !== undefined ? { text: dto.notes } : undefined;

    const result = await this.prisma.securityIncident.updateMany({
      where: { id, tenantId },
      data: {
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.severity !== undefined && { severity: dto.severity }),
        ...(dto.containedAt !== undefined && { containedAt: new Date(dto.containedAt) }),
        ...(dto.resolvedAt !== undefined && { resolvedAt: new Date(dto.resolvedAt) }),
        ...(dto.regulatorNotificationDueAt !== undefined && {
          regulatorNotificationDueAt: new Date(dto.regulatorNotificationDueAt),
        }),
        ...(dto.affectedDataTypes !== undefined && { affectedDataTypes: dto.affectedDataTypes }),
        ...(notesJson !== undefined && { notesJson }),
      },
    });
    if (result.count === 0) throw new NotFoundException('Incident not found');

    const record = await this.prisma.securityIncident.findFirstOrThrow({ where: { id, tenantId } });
    return toDto(record);
  }
}
