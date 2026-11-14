import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { DocumentLanguage, DocumentLanguageSource } from './document-generation.types';

export interface ResolvedDocumentLanguage {
  language: DocumentLanguage;
  source: DocumentLanguageSource;
}

const SUPPORTED: DocumentLanguage[] = ['ru', 'en', 'he'];
const isSupported = (v: unknown): v is DocumentLanguage =>
  typeof v === 'string' && SUPPORTED.includes(v as DocumentLanguage);

@Injectable()
export class LanguagePolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async resolveDocumentLanguage(input: {
    counterpartyCompanyId?: string | null;
    contactId?: string | null;
    userOverride?: DocumentLanguage | null;
  }): Promise<ResolvedDocumentLanguage> {
    if (isSupported(input.userOverride)) {
      return { language: input.userOverride, source: 'user_selected' };
    }

    const tenantId = this.tenantContext.getTenantId();

    if (input.contactId && this.prisma.connectionEnabled) {
      const contact = await this.prisma.crmContact.findFirst({
        where: { id: input.contactId, company: { tenantId } },
        select: { communicationLanguage: true },
      });
      if (isSupported(contact?.communicationLanguage)) {
        return { language: contact.communicationLanguage, source: 'contact' };
      }
    }

    if (input.counterpartyCompanyId && this.prisma.connectionEnabled) {
      const company = await this.prisma.crmCompany.findFirst({
        where: { id: input.counterpartyCompanyId, tenantId },
        select: { communicationLanguage: true },
      });
      if (isSupported(company?.communicationLanguage)) {
        return { language: company.communicationLanguage, source: 'counterparty' };
      }
    }

    if (this.prisma.connectionEnabled) {
      const langSetting = await this.prisma.systemSettings.findUnique({
        where: { tenantId_key: { tenantId, key: 'company.defaultDocumentLanguage' } },
      });
      if (isSupported(langSetting?.value)) {
        return { language: langSetting.value, source: 'tenant_default' };
      }
      const tenant = await this.prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { defaultDocumentLanguage: true },
      });
      if (isSupported(tenant?.defaultDocumentLanguage)) {
        return { language: tenant.defaultDocumentLanguage, source: 'tenant_default' };
      }
    }

    return { language: 'ru', source: 'tenant_default' };
  }
}
