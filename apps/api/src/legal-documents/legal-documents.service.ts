import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type {
  AcceptanceRecordDto,
  CreateLegalDocVersionDto,
  LegalDocType,
  LegalDocVersionDto,
  RecordAcceptanceDto,
} from './legal-documents.types';

@Injectable()
export class LegalDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Versions
  // -------------------------------------------------------------------------

  /** Returns the current active version for a docType (latest effectiveAt <= now). */
  async getCurrentVersion(docType: LegalDocType): Promise<LegalDocVersionDto | null> {
    const row = await this.prisma.legalDocumentVersion.findFirst({
      where: {
        docType,
        effectiveAt: { lte: new Date() },
      },
      orderBy: { effectiveAt: 'desc' },
    });

    return row ? this.mapVersion(row) : null;
  }

  /** Returns all versions for a docType, newest first. */
  async getVersions(docType: LegalDocType): Promise<LegalDocVersionDto[]> {
    const rows = await this.prisma.legalDocumentVersion.findMany({
      where: { docType },
      orderBy: { effectiveAt: 'desc' },
    });

    return rows.map((r) => this.mapVersion(r));
  }

  /** Admin: create a new document version. */
  async createVersion(dto: CreateLegalDocVersionDto): Promise<LegalDocVersionDto> {
    const row = await this.prisma.legalDocumentVersion.create({
      data: {
        docType: dto.docType,
        version: dto.version,
        contentHash: dto.contentHash,
        effectiveAt: new Date(dto.effectiveAt),
      },
    });

    return this.mapVersion(row);
  }

  // -------------------------------------------------------------------------
  // Acceptances
  // -------------------------------------------------------------------------

  /**
   * Checks whether the given tenant/user has accepted the current version of
   * each requested docType. Returns a map of docType → boolean.
   */
  async checkAcceptance(
    tenantId: string,
    userId: string,
    docTypes: LegalDocType[],
  ): Promise<Record<LegalDocType, boolean>> {
    const result = {} as Record<LegalDocType, boolean>;

    await Promise.all(
      docTypes.map(async (docType) => {
        const current = await this.getCurrentVersion(docType);
        if (!current) {
          result[docType] = true; // no published version yet → not blocking
          return;
        }

        const acceptance = await this.prisma.legalAcceptance.findFirst({
          where: {
            tenantId,
            userId,
            versionId: current.id,
          },
        });

        result[docType] = acceptance !== null;
      }),
    );

    return result;
  }

  /**
   * Records acceptance of a document version.
   * Idempotent — silently skips if the user has already accepted this version.
   */
  async recordAcceptance(
    tenantId: string,
    userId: string,
    dto: RecordAcceptanceDto,
    actor: AuthUser,
  ): Promise<AcceptanceRecordDto> {
    // Check whether already accepted
    const existing = await this.prisma.legalAcceptance.findFirst({
      where: { tenantId, userId, versionId: dto.versionId },
      include: { version: true },
    });

    if (existing) {
      return this.mapAcceptance(existing);
    }

    // Verify the version exists
    const docVersion = await this.prisma.legalDocumentVersion.findUnique({
      where: { id: dto.versionId },
    });
    if (!docVersion) {
      throw new NotFoundException(`Legal document version ${dto.versionId} not found`);
    }

    const row = await this.prisma.legalAcceptance.create({
      data: {
        versionId: dto.versionId,
        tenantId,
        userId,
        ip: dto.ip,
        userAgent: dto.userAgent,
      },
      include: { version: true },
    });

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'legal_acceptance.recorded',
      entityType: 'legal_document_version',
      entityId: docVersion.id,
      entityLabel: `${docVersion.docType} v${docVersion.version}`,
      detail: { tenantId, userId, ip: dto.ip },
    });

    return this.mapAcceptance(row);
  }

  /** Returns full acceptance history for a tenant/user, newest first. */
  async getAcceptanceHistory(
    tenantId: string,
    userId: string,
  ): Promise<AcceptanceRecordDto[]> {
    const rows = await this.prisma.legalAcceptance.findMany({
      where: { tenantId, userId },
      include: { version: true },
      orderBy: { acceptedAt: 'desc' },
    });

    return rows.map((r) => this.mapAcceptance(r));
  }

  // -------------------------------------------------------------------------
  // Mappers
  // -------------------------------------------------------------------------

  private mapVersion(row: {
    id: string;
    docType: string;
    version: string;
    contentHash: string;
    effectiveAt: Date;
    createdAt: Date;
  }): LegalDocVersionDto {
    return {
      id: row.id,
      docType: row.docType as LegalDocType,
      version: row.version,
      contentHash: row.contentHash,
      effectiveAt: row.effectiveAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    };
  }

  private mapAcceptance(row: {
    id: string;
    versionId: string;
    tenantId: string;
    userId: string;
    ip: string;
    userAgent: string;
    acceptedAt: Date;
    version: { docType: string; version: string };
  }): AcceptanceRecordDto {
    return {
      id: row.id,
      versionId: row.versionId,
      tenantId: row.tenantId,
      userId: row.userId,
      ip: row.ip,
      userAgent: row.userAgent,
      acceptedAt: row.acceptedAt.toISOString(),
      docType: row.version.docType as LegalDocType,
      version: row.version.version,
    };
  }
}
