import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { assertBrandingImageValue } from './branding-image-safety';

const COMPANY_NAME_KEY = 'company.name';
const COMPANY_LOGO_KEY = 'company.logoUrl';
const COMPANY_ADDRESS_KEY = 'company.address';
const COMPANY_PHONE_KEY = 'company.phone';
const COMPANY_EMAIL_KEY = 'company.email';
const COMPANY_TAX_ID_KEY = 'company.taxId';
const COMPANY_BANK_DETAILS_KEY = 'company.bankDetails';
const COMPANY_ACCENT_COLOR_KEY = 'company.accentColor';
const COMPANY_FONT_KEY = 'company.font';
const COMPANY_STAMP_URL_KEY = 'company.stampUrl';
const COMPANY_SIGNATORY_NAME_KEY = 'company.signatoryName';
const COMPANY_SIGNATORY_TITLE_KEY = 'company.signatoryTitle';
const COMPANY_DEFAULT_DOCUMENT_LANGUAGE_KEY = 'company.defaultDocumentLanguage';

const ALL_COMPANY_KEYS = [
  COMPANY_NAME_KEY,
  COMPANY_LOGO_KEY,
  COMPANY_ADDRESS_KEY,
  COMPANY_PHONE_KEY,
  COMPANY_EMAIL_KEY,
  COMPANY_TAX_ID_KEY,
  COMPANY_BANK_DETAILS_KEY,
  COMPANY_ACCENT_COLOR_KEY,
  COMPANY_FONT_KEY,
  COMPANY_STAMP_URL_KEY,
  COMPANY_SIGNATORY_NAME_KEY,
  COMPANY_SIGNATORY_TITLE_KEY,
  COMPANY_DEFAULT_DOCUMENT_LANGUAGE_KEY,
];

const VALID_FONTS = ['inter', 'roboto', 'open-sans', 'lato'] as const;
const VALID_DOC_LANGUAGES = ['ru', 'en', 'he'] as const;
const VALID_INTERFACE_LOCALES = ['ru', 'en', 'he'] as const;

export interface CompanySettings {
  name: string;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  taxId: string | null;
  bankDetails: string | null;
  accentColor: string | null;
  font: string | null;
  stampUrl: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
  defaultDocumentLanguage: string | null;
  // Tenant-level fields (BUG-107) — sourced from `Tenant` row, not
  // SystemSettings. `country` is read-only here (VAT + legal documents
  // depend on it; changing requires a separate migration flow).
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
}

@Injectable()
export class SettingsService {
  private memoryStore = new Map<string, string>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async getCompanySettings(): Promise<CompanySettings> {
    let map: Map<string, string>;
    const tenantId = this.tenantContext.getTenantId();

    let country = 'IL';
    let defaultLocale = 'en';
    let defaultCurrency = 'USD';

    if (this.prismaService.connectionEnabled) {
      const [rows, tenant] = await Promise.all([
        this.prismaService.systemSettings.findMany({
          where: { key: { in: ALL_COMPANY_KEYS }, tenantId },
        }),
        this.prismaService.tenant.findUnique({
          where: { id: tenantId },
          select: { country: true, defaultLocale: true, defaultCurrency: true },
        }),
      ]);
      map = new Map(rows.map((r) => [r.key, r.value]));
      if (tenant) {
        country = tenant.country;
        defaultLocale = tenant.defaultLocale;
        defaultCurrency = tenant.defaultCurrency;
      }
    } else {
      map = new Map(
        ALL_COMPANY_KEYS
          .filter((k) => this.memoryStore.has(k))
          .map((k) => [k, this.memoryStore.get(k)!]),
      );
    }

    return {
      name: map.get(COMPANY_NAME_KEY) ?? process.env.NEXT_PUBLIC_COMPANY_NAME ?? 'Toplegen',
      logoUrl: map.get(COMPANY_LOGO_KEY) ?? process.env.NEXT_PUBLIC_COMPANY_LOGO_URL ?? null,
      address: map.get(COMPANY_ADDRESS_KEY) ?? process.env.OUR_COMPANY_ADDRESS ?? null,
      phone: map.get(COMPANY_PHONE_KEY) ?? process.env.OUR_COMPANY_PHONE ?? null,
      email: map.get(COMPANY_EMAIL_KEY) ?? process.env.OUR_COMPANY_EMAIL ?? null,
      taxId: map.get(COMPANY_TAX_ID_KEY) ?? null,
      bankDetails: map.get(COMPANY_BANK_DETAILS_KEY) ?? null,
      accentColor: map.get(COMPANY_ACCENT_COLOR_KEY) ?? null,
      font: map.get(COMPANY_FONT_KEY) ?? null,
      stampUrl: map.get(COMPANY_STAMP_URL_KEY) ?? null,
      signatoryName: map.get(COMPANY_SIGNATORY_NAME_KEY) ?? null,
      signatoryTitle: map.get(COMPANY_SIGNATORY_TITLE_KEY) ?? null,
      defaultDocumentLanguage: map.get(COMPANY_DEFAULT_DOCUMENT_LANGUAGE_KEY) ?? null,
      country,
      defaultLocale,
      defaultCurrency,
    };
  }

  async updateCompanySettings(input: {
    name?: string;
    logoUrl?: string | null;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    taxId?: string | null;
    bankDetails?: string | null;
    accentColor?: string | null;
    font?: string | null;
    stampUrl?: string | null;
    signatoryName?: string | null;
    signatoryTitle?: string | null;
    defaultDocumentLanguage?: string | null;
    defaultLocale?: string;
    defaultCurrency?: string;
  }): Promise<CompanySettings> {
    if (input.name !== undefined && !input.name?.trim()) {
      throw new BadRequestException('Company name cannot be empty');
    }

    if (input.accentColor !== undefined && input.accentColor !== null && input.accentColor !== '') {
      if (!/^#[0-9a-fA-F]{6}$/.test(input.accentColor)) {
        throw new BadRequestException('Invalid accent color format');
      }
    }

    if (input.font !== undefined && input.font !== null && input.font !== '') {
      if (!(VALID_FONTS as readonly string[]).includes(input.font)) {
        throw new BadRequestException(`Invalid font. Must be one of: ${VALID_FONTS.join(', ')}`);
      }
    }

    if (input.defaultDocumentLanguage !== undefined && input.defaultDocumentLanguage !== null && input.defaultDocumentLanguage !== '') {
      if (!(VALID_DOC_LANGUAGES as readonly string[]).includes(input.defaultDocumentLanguage)) {
        throw new BadRequestException(`Invalid document language. Must be one of: ${VALID_DOC_LANGUAGES.join(', ')}`);
      }
    }

    if (input.defaultLocale !== undefined && !(VALID_INTERFACE_LOCALES as readonly string[]).includes(input.defaultLocale)) {
      throw new BadRequestException(`Invalid default locale. Must be one of: ${VALID_INTERFACE_LOCALES.join(', ')}`);
    }

    if (input.defaultCurrency !== undefined) {
      if (!/^[A-Z]{3}$/.test(input.defaultCurrency)) {
        throw new BadRequestException('defaultCurrency must be a 3-letter ISO currency code');
      }
    }

    await assertBrandingImageValue('logoUrl', input.logoUrl);
    await assertBrandingImageValue('stampUrl', input.stampUrl);

    const stringFields: Array<[string | undefined | null, string]> = [
      [input.name, COMPANY_NAME_KEY],
      [input.address, COMPANY_ADDRESS_KEY],
      [input.phone, COMPANY_PHONE_KEY],
      [input.email, COMPANY_EMAIL_KEY],
      [input.taxId, COMPANY_TAX_ID_KEY],
      [input.bankDetails, COMPANY_BANK_DETAILS_KEY],
      [input.accentColor, COMPANY_ACCENT_COLOR_KEY],
      [input.font, COMPANY_FONT_KEY],
      [input.signatoryName, COMPANY_SIGNATORY_NAME_KEY],
      [input.signatoryTitle, COMPANY_SIGNATORY_TITLE_KEY],
      [input.defaultDocumentLanguage, COMPANY_DEFAULT_DOCUMENT_LANGUAGE_KEY],
    ];

    const tenantId = this.tenantContext.getTenantId();

    for (const [value, key] of stringFields) {
      if (value === undefined) continue;
      if (value === null || value === '') {
        if (this.prismaService.connectionEnabled) {
          await this.prismaService.systemSettings.deleteMany({ where: { tenantId, key } });
        } else {
          this.memoryStore.delete(key);
        }
      } else {
        const trimmed = value.trim();
        if (this.prismaService.connectionEnabled) {
          await this.prismaService.systemSettings.upsert({
            where: { tenantId_key: { tenantId, key } },
            create: { tenantId, key, value: trimmed },
            update: { value: trimmed },
          });
        } else {
          this.memoryStore.set(key, trimmed);
        }
      }
    }

    for (const [value, key] of [
      [input.logoUrl, COMPANY_LOGO_KEY],
      [input.stampUrl, COMPANY_STAMP_URL_KEY],
    ] as Array<[string | null | undefined, string]>) {
      if (value === undefined) continue;
      if (this.prismaService.connectionEnabled) {
        if (value === null) {
          await this.prismaService.systemSettings.deleteMany({ where: { tenantId, key } });
        } else {
          await this.prismaService.systemSettings.upsert({
            where: { tenantId_key: { tenantId, key } },
            create: { tenantId, key, value },
            update: { value },
          });
        }
      } else {
        if (value === null) {
          this.memoryStore.delete(key);
        } else {
          this.memoryStore.set(key, value);
        }
      }
    }

    // Tenant-level fields (BUG-107) — written to the Tenant row, not
    // SystemSettings. Country is intentionally NOT updatable here — it
    // affects VAT/legal and needs a separate migration flow.
    if (this.prismaService.connectionEnabled && (input.defaultLocale !== undefined || input.defaultCurrency !== undefined)) {
      const tenantPatch: { defaultLocale?: string; defaultCurrency?: string } = {};
      if (input.defaultLocale !== undefined) tenantPatch.defaultLocale = input.defaultLocale;
      if (input.defaultCurrency !== undefined) tenantPatch.defaultCurrency = input.defaultCurrency;
      await this.prismaService.tenant.update({
        where: { id: tenantId },
        data: tenantPatch,
      });
    }

    return this.getCompanySettings();
  }
}
