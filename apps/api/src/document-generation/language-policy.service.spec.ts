import { LanguagePolicyService } from './language-policy.service';

const TENANT = 'tenant-a';
const FOREIGN = 'tenant-b';

type Lang = string | null;
interface World {
  contacts?: Array<{ id: string; tenantId: string; communicationLanguage: Lang }>;
  companies?: Array<{ id: string; tenantId: string; communicationLanguage: Lang }>;
  setting?: { tenantId: string; value: Lang };
  tenant?: { id: string; defaultDocumentLanguage: Lang };
  connectionEnabled?: boolean;
}

// A fake that honours the tenant filters and the selected columns, like the database:
// a missing filter lets the foreign row through, a missing column reads as absent.
const pick = <T extends object>(row: T | null | undefined, select?: Record<string, boolean>) =>
  row ? Object.fromEntries(Object.entries(row).filter(([key]) => select?.[key] === true)) : null;

function service(world: World) {
  const prisma = {
    connectionEnabled: world.connectionEnabled ?? true,
    crmContact: {
      findFirst: async ({ where, select }: { where: { id: string; company?: { tenantId?: string } }; select?: Record<string, boolean> }) =>
        pick((world.contacts ?? []).find((c) => c.id === where.id && (where.company?.tenantId === undefined || c.tenantId === where.company.tenantId)), select),
    },
    crmCompany: {
      findFirst: async ({ where, select }: { where: { id: string; tenantId?: string }; select?: Record<string, boolean> }) =>
        pick((world.companies ?? []).find((c) => c.id === where.id && (where.tenantId === undefined || c.tenantId === where.tenantId)), select),
    },
    systemSettings: {
      findUnique: async ({ where }: { where: { tenantId_key: { tenantId: string; key: string } } }) =>
        world.setting && world.setting.tenantId === where.tenantId_key.tenantId && where.tenantId_key.key === 'company.defaultDocumentLanguage'
          ? { value: world.setting.value } : null,
    },
    tenant: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) =>
        pick(world.tenant && world.tenant.id === where.id ? world.tenant : null, select),
    },
  };
  return new LanguagePolicyService(prisma as never, { getTenantId: () => TENANT } as never);
}

const everything: World = {
  contacts: [{ id: 'contact-1', tenantId: TENANT, communicationLanguage: 'he' }],
  companies: [{ id: 'company-1', tenantId: TENANT, communicationLanguage: 'en' }],
  setting: { tenantId: TENANT, value: 'ru' },
  tenant: { id: TENANT, defaultDocumentLanguage: 'en' },
};

describe('LanguagePolicyService: which language a customer document is issued in', () => {
  it('lets an explicit user choice win over every stored preference', async () => {
    await expect(service(everything).resolveDocumentLanguage({ contactId: 'contact-1', counterpartyCompanyId: 'company-1', userOverride: 'en' }))
      .resolves.toEqual({ language: 'en', source: 'user_selected' });
  });

  it('prefers the contact, then the counterparty, then the tenant setting, then the tenant default', async () => {
    const input = { contactId: 'contact-1', counterpartyCompanyId: 'company-1' };
    await expect(service(everything).resolveDocumentLanguage(input)).resolves.toEqual({ language: 'he', source: 'contact' });
    await expect(service({ ...everything, contacts: [] }).resolveDocumentLanguage(input))
      .resolves.toEqual({ language: 'en', source: 'counterparty' });
    await expect(service({ ...everything, contacts: [], companies: [] }).resolveDocumentLanguage(input))
      .resolves.toEqual({ language: 'ru', source: 'tenant_default' });
    await expect(service({ tenant: { id: TENANT, defaultDocumentLanguage: 'he' } }).resolveDocumentLanguage(input))
      .resolves.toEqual({ language: 'he', source: 'tenant_default' });
  });

  it('falls back to Russian when nothing usable is stored or the database is off', async () => {
    await expect(service({}).resolveDocumentLanguage({})).resolves.toEqual({ language: 'ru', source: 'tenant_default' });
    await expect(service({ ...everything, setting: { tenantId: TENANT, value: 'he' }, connectionEnabled: false })
      .resolveDocumentLanguage({ contactId: 'contact-1', counterpartyCompanyId: 'company-1' }))
      .resolves.toEqual({ language: 'ru', source: 'tenant_default' });
  });

  it('skips unsupported or empty stored values instead of issuing a document in them', async () => {
    const world: World = {
      contacts: [{ id: 'contact-1', tenantId: TENANT, communicationLanguage: 'de' }],
      companies: [{ id: 'company-1', tenantId: TENANT, communicationLanguage: null }],
      setting: { tenantId: TENANT, value: 'fr' },
      tenant: { id: TENANT, defaultDocumentLanguage: 'en' },
    };
    await expect(service(world).resolveDocumentLanguage({ contactId: 'contact-1', counterpartyCompanyId: 'company-1', userOverride: 'xx' as never }))
      .resolves.toEqual({ language: 'en', source: 'tenant_default' });
  });

  it('never takes the language from another tenant\'s contact or company', async () => {
    const world: World = {
      contacts: [{ id: 'contact-1', tenantId: FOREIGN, communicationLanguage: 'he' }],
      companies: [{ id: 'company-1', tenantId: FOREIGN, communicationLanguage: 'en' }],
    };
    await expect(service(world).resolveDocumentLanguage({ contactId: 'contact-1', counterpartyCompanyId: 'company-1' }))
      .resolves.toEqual({ language: 'ru', source: 'tenant_default' });
  });
});
