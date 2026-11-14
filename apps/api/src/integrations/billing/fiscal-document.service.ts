import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class FiscalDocumentService {
  constructor(private readonly prisma: PrismaService) {}

  async companySyncSummary(tenantId: string, companyId: string) {
    const company = await this.prisma.crmCompany.findFirst({ where: { tenantId, id: companyId }, select: { id: true } });
    if (!company) throw new NotFoundException('Company not found');
    const last = await this.prisma.externalSyncLog.findFirst({
      where: { tenantId, provider: 'icount', entityType: 'documents' }, orderBy: { startedAt: 'desc' },
      select: { status: true, startedAt: true, finishedAt: true },
    });
    return { scope: 'integration', lastRun: last };
  }

  async listForEntity(tenantId: string, entityType: string, entityId: string) {
    return this.prisma.fiscalDocument.findMany({
      where: { tenantId, entityType, entityId },
      orderBy: { issuedAt: 'desc' },
    });
  }

  async listForCompany(tenantId: string, companyId: string) {
    return this.prisma.fiscalDocument.findMany({
      where: { tenantId, companyId },
      orderBy: { issuedAt: 'desc' },
    });
  }

  async listRecent(tenantId: string, limit = 50) {
    return this.prisma.fiscalDocument.findMany({
      where: { tenantId },
      orderBy: { issuedAt: 'desc' },
      take: limit,
    });
  }

  async findByExternalId(tenantId: string, provider: string, externalId: string) {
    return this.prisma.fiscalDocument.findFirst({
      where: { tenantId, provider, externalId },
    });
  }
}
