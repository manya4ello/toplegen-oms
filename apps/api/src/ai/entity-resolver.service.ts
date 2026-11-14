import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CompaniesService } from '../companies/companies.service';
import { ProductsService } from '../products/products.service';
import type { AuthUser } from '../auth/auth.types';
import { isCompanyVisibleTo } from '../companies/company-visibility';
import { phoneDigits, phoneLookupForms } from '../companies/phone-lookup';
import type { CompanyContact, CompanyListItem } from '../companies/companies.types';
import type { ProductListItem } from '../products/products.types';
import type {
  EntityResolutionCandidate,
  EntityResolutionResponse,
  ResolveCompanyRequest,
  ResolveContactRequest,
  ResolvePhoneRequest,
  ResolveProductRequest,
  PhoneMatch,
} from './api-entity-resolution.types';

const AMBIGUOUS_DELTA = 8;
const MIN_MATCH_SCORE = 35;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface PhoneMatchRow {
  companyId: string;
  displayName: string;
  legalName: string | null;
  managerUserId: string | null;
  source: PhoneMatch['source'];
  contactId: string | null;
  contactName: string | null;
}

@Injectable()
export class EntityResolverService {
  private readonly logger = new Logger(EntityResolverService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly companiesService: CompaniesService,
    private readonly productsService: ProductsService,
  ) {}

  async resolve(entityRef: string, tenantId: string): Promise<string | null> {
    const upper = entityRef.trim().toUpperCase();

    try {
      if (/^SO-\d+$/.test(upper)) {
        const so = await this.prisma.salesOrder.findFirst({
          where: { orderNo: upper, tenantId },
          select: { id: true },
        });
        return so
          ? `/app/sales-orders/${so.id}`
          : `/app/sales-orders?search=${encodeURIComponent(upper)}`;
      }

      if (/^RFQ-\d+$/.test(upper)) {
        const rfq = await this.prisma.salesRfq.findFirst({
          where: { rfqNo: upper, tenantId },
          select: { id: true },
        });
        return rfq
          ? `/app/rfqs/${rfq.id}`
          : `/app/rfqs?search=${encodeURIComponent(upper)}`;
      }

      if (/^PO-\d+$/.test(upper)) {
        const po = await this.prisma.procPurchaseOrder.findFirst({
          where: { poNo: upper, tenantId },
          select: { id: true },
        });
        return po
          ? `/app/purchase-orders/${po.id}`
          : `/app/purchase-orders?search=${encodeURIComponent(upper)}`;
      }

      if (/^SH-\d+$/.test(upper)) {
        const sh = await this.prisma.logShipment.findFirst({
          where: { shipmentNo: upper, tenantId },
          select: { id: true },
        });
        return sh
          ? `/app/shipments/${sh.id}`
          : `/app/shipments?search=${encodeURIComponent(upper)}`;
      }

      if (/^QT-\d+$/.test(upper)) {
        const qt = await this.prisma.salesQuotation.findFirst({
          where: { quotationNo: upper, tenantId },
          select: { id: true },
        });
        return qt
          ? `/app/quotations/${qt.id}`
          : `/app/quotations?search=${encodeURIComponent(upper)}`;
      }

      // Try company name (case-insensitive substring match)
      const company = await this.prisma.crmCompany.findFirst({
        where: {
          displayName: { contains: entityRef, mode: 'insensitive' },
          tenantId,
        },
        select: { id: true },
      });
      if (company) return `/app/companies/${company.id}`;

      return null;
    } catch (err) {
      this.logger.error(`EntityResolver.resolve failed for "${entityRef}": ${err}`);
      return null;
    }
  }

  async resolveCompany(
    input: ResolveCompanyRequest,
    actor: AuthUser,
  ): Promise<EntityResolutionResponse> {
    const query = {
      name: input.name?.trim() || undefined,
      email: input.email?.trim() || undefined,
      taxId: input.taxId?.trim() || undefined,
    };
    const search = query.taxId ?? query.email ?? query.name;

    if (!search) {
      return this.notFound('company', query, 'Company lookup needs name, email, or taxId');
    }

    const items = await this.companiesService.listCompanies(search, undefined, actor);
    const scored = (await Promise.all(items.map((company) => this.scoreCompany(company, query))))
      .filter((candidate) => candidate.relevance >= MIN_MATCH_SCORE)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, 5);

    return this.toResolution('company', query, scored);
  }

  async resolveContact(
    input: ResolveContactRequest,
    actor?: AuthUser,
  ): Promise<EntityResolutionResponse> {
    const query = {
      companyId: input.companyId?.trim() || undefined,
      name: input.name?.trim() || undefined,
      email: input.email?.trim() || undefined,
    };

    if (!query.companyId || (!query.name && !query.email)) {
      return this.notFound(
        'contact',
        query,
        'Contact lookup needs companyId and name or email',
      );
    }

    const contactQuery: ResolveContactRequest = {
      companyId: query.companyId,
      name: query.name,
      email: query.email,
    };
    let contacts: CompanyContact[];
    try {
      contacts = await this.companiesService.listContacts(contactQuery.companyId, actor);
    } catch {
      return this.notFound('contact', query, 'Company or contact not found');
    }
    const scored = contacts
      .map((contact) => this.scoreContact(contact, contactQuery))
      .filter((candidate) => candidate.relevance >= MIN_MATCH_SCORE)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, 5);

    return this.toResolution('contact', query, scored);
  }

  /**
   * Identifies a company by a phone number. One company means exact; a number on
   * two or more companies is ambiguous and identifies nobody. Uniqueness is
   * decided across the whole tenant before the caller's visibility applies, so a
   * restricted caller cannot read a shared number as exact.
   */
  async resolvePhone(
    input: ResolvePhoneRequest,
    actor: AuthUser,
  ): Promise<EntityResolutionResponse> {
    const normalized = phoneDigits(input?.phone) ?? undefined;
    const query = { phone: input?.phone?.trim() || undefined, normalized };
    if (!normalized) {
      return {
        ...this.notFound('company', query, 'A full phone number is required'),
        code: 'PHONE_INVALID',
        suggestedActions: ['ask_user_for_full_phone_number'],
      };
    }
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException('Phone lookup requires the database');
    }

    const forms = phoneLookupForms(
      input.phone,
      await this.readTenantCountry(actor.tenantId),
    );
    const rows = await this.findPhoneMatches(actor.tenantId, forms);
    const byCompany = new Map<string, PhoneMatchRow[]>();
    for (const row of rows) {
      byCompany.set(row.companyId, [...(byCompany.get(row.companyId) ?? []), row]);
    }
    const candidates = [...byCompany.values()]
      .filter(([row]) =>
        isCompanyVisibleTo({ managerUserId: row!.managerUserId }, actor),
      )
      .map((matches): EntityResolutionCandidate => {
        const [row] = matches as [PhoneMatchRow];
        return {
          id: row.companyId,
          type: 'company',
          label: row.displayName,
          secondaryLabel: row.legalName,
          relevance: 100,
          reason: 'phone number match',
          href: `/app/companies/${row.companyId}`,
          matchedVia: matches.map((match) => ({
            source: match.source,
            ...(match.contactId ? { contactId: match.contactId } : {}),
            ...(match.contactName ? { contactName: match.contactName } : {}),
          })),
        };
      });

    if (byCompany.size > 1) {
      return {
        status: 'ambiguous',
        code: 'AMBIGUOUS_MATCH',
        message: 'This phone number is on more than one company; nobody is identified',
        entityType: 'company',
        query,
        resolved: null,
        candidates,
        suggestedActions: ['ask_user_to_choose_candidate'],
      };
    }
    if (candidates.length === 0) {
      return {
        ...this.notFound('company', query, 'No company has this phone number'),
        code: 'PHONE_NOT_FOUND',
      };
    }
    return {
      status: 'exact',
      code: 'PHONE_RESOLVED',
      message: 'company resolved',
      entityType: 'company',
      query,
      resolved: candidates[0]!,
      candidates,
      suggestedActions: ['use_resolved_entity'],
    };
  }

  private async readTenantCountry(tenantId: string): Promise<string | null> {
    if (!UUID_PATTERN.test(tenantId)) return null;
    const tenant = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
      select: { country: true },
    });
    return tenant?.country ?? null;
  }

  private findPhoneMatches(tenantId: string, forms: string[]) {
    const contactArm = (column: 'phone' | 'mobile', source: PhoneMatch['source']) => Prisma.sql`
      SELECT c.id AS "companyId", c."displayName", c."legalName", c."managerUserId",
             ${source} AS source, k.id::text AS "contactId", k."fullName" AS "contactName"
      FROM crm_contacts k JOIN crm_companies c ON c.id = k."companyId"
      WHERE c."tenantId" = ${tenantId} AND c."isActive" AND k."isActive"
        AND crm_phone_digits(k.${Prisma.raw(`"${column}"`)}) = ANY(${forms})`;
    return this.prisma.$queryRaw<PhoneMatchRow[]>`
      ${contactArm('phone', 'contact_phone')}
      UNION ALL
      ${contactArm('mobile', 'contact_mobile')}
      UNION ALL
      SELECT c.id, c."displayName", c."legalName", c."managerUserId",
             'whatsapp_channel', NULL, NULL
      FROM crm_company_channels ch JOIN crm_companies c ON c.id = ch."companyId"
      WHERE ch."tenantId" = ${tenantId} AND c."tenantId" = ${tenantId}
        AND ch.platform = 'whatsapp' AND ch."isActive" AND c."isActive"
        AND crm_phone_digits(ch."externalId") = ANY(${forms})`;
  }

  async resolveProduct(input: ResolveProductRequest): Promise<EntityResolutionResponse> {
    const query = {
      query: input.query?.trim() || undefined,
      sku: input.sku?.trim() || undefined,
      manufacturerPartNo: input.manufacturerPartNo?.trim() || undefined,
    };
    const search = query.sku ?? query.manufacturerPartNo ?? query.query;

    if (!search) {
      return this.notFound(
        'product',
        query,
        'Product lookup needs query, sku, or manufacturerPartNo',
      );
    }

    const items = await this.productsService.listProducts(search);
    const scored = items
      .map((product) => this.scoreProduct(product, query))
      .filter((candidate) => candidate.relevance >= MIN_MATCH_SCORE)
      .sort((a, b) => b.relevance - a.relevance)
      .slice(0, 5);

    return this.toResolution('product', query, scored);
  }

  private async scoreCompany(
    company: CompanyListItem,
    query: ResolveCompanyRequest,
  ): Promise<EntityResolutionCandidate> {
    const reasons: string[] = [];
    const scores: number[] = [];

    if (query.taxId) {
      scores.push(this.scoreText(company.taxId, query.taxId, 'taxId', reasons, 100));
    }
    if (query.email) {
      try {
        const workspace = await this.companiesService.getCompanyWorkspace(company.id);
        scores.push(
          ...workspace.contacts.map((contact) =>
            this.scoreText(contact.email, query.email!, 'contactEmail', reasons, 100),
          ),
        );
      } catch {
        scores.push(0);
      }
    }
    if (query.name) {
      scores.push(this.scoreText(company.displayName, query.name, 'displayName', reasons, 95));
      scores.push(this.scoreText(company.legalName, query.name, 'legalName', reasons, 90));
    }

    return {
      id: company.id,
      type: 'company',
      label: company.displayName,
      secondaryLabel: [company.legalName, company.taxId, company.countryCode]
        .filter(Boolean)
        .join(' · '),
      relevance: Math.max(0, ...scores),
      reason: reasons[0] ?? 'matched company fields',
      href: `/app/companies/${company.id}`,
    };
  }

  private scoreContact(
    contact: CompanyContact,
    query: ResolveContactRequest,
  ): EntityResolutionCandidate {
    const reasons: string[] = [];
    const scores: number[] = [];

    if (query.email) {
      scores.push(this.scoreText(contact.email, query.email, 'email', reasons, 100));
    }
    if (query.name) {
      scores.push(this.scoreText(contact.fullName, query.name, 'fullName', reasons, 95));
    }

    return {
      id: contact.id,
      type: 'contact',
      label: contact.fullName,
      secondaryLabel: [contact.email, contact.positionTitle].filter(Boolean).join(' · '),
      relevance: Math.max(0, ...scores),
      reason: reasons[0] ?? 'matched contact fields',
      href: `/app/companies/${contact.companyId}`,
    };
  }

  private scoreProduct(
    product: ProductListItem,
    query: ResolveProductRequest,
  ): EntityResolutionCandidate {
    const reasons: string[] = [];
    const scores: number[] = [];
    const identifiers = product.identifiers.map((identifier) => identifier.value);

    if (query.sku) {
      scores.push(this.scoreText(product.internalCode, query.sku, 'internalCode', reasons, 100));
      scores.push(...identifiers.map((value) => this.scoreText(value, query.sku!, 'identifier', reasons, 95)));
    }
    if (query.manufacturerPartNo) {
      scores.push(
        this.scoreText(
          product.manufacturerPartNumber ?? '',
          query.manufacturerPartNo,
          'manufacturerPartNumber',
          reasons,
          100,
        ),
      );
    }
    if (query.query) {
      scores.push(this.scoreText(product.defaultName, query.query, 'defaultName', reasons, 90));
      scores.push(this.scoreText(product.brand, query.query, 'brand', reasons, 60));
      scores.push(this.scoreText(product.manufacturer, query.query, 'manufacturer', reasons, 60));
    }

    return {
      id: product.id,
      type: 'product',
      label: product.defaultName,
      secondaryLabel: [product.internalCode, product.manufacturerPartNumber, product.brand]
        .filter(Boolean)
        .join(' · '),
      relevance: Math.max(0, ...scores),
      reason: reasons[0] ?? 'matched product fields',
      href: `/app/products/${product.id}`,
    };
  }

  private scoreText(
    value: string,
    query: string,
    field: string,
    reasons: string[],
    exactScore: number,
  ): number {
    const normalizedValue = normalize(value);
    const normalizedQuery = normalize(query);
    if (!normalizedValue || !normalizedQuery) return 0;

    if (normalizedValue === normalizedQuery) {
      reasons.push(`exact ${field} match`);
      return exactScore;
    }
    if (normalizedValue.includes(normalizedQuery)) {
      reasons.push(`${field} contains query`);
      return Math.min(exactScore - 10, 85);
    }
    if (tokenOverlapScore(normalizedValue, normalizedQuery) >= 0.6) {
      reasons.push(`${field} token overlap`);
      return Math.min(exactScore - 20, 75);
    }
    return 0;
  }

  private toResolution(
    entityType: 'company' | 'contact' | 'product',
    query: Record<string, string | undefined>,
    candidates: EntityResolutionCandidate[],
  ): EntityResolutionResponse {
    if (candidates.length === 0) {
      return this.notFound(entityType, query);
    }

    const best = candidates[0]!;
    const second = candidates[1];
    const isExact = best.relevance >= 95 && (!second || best.relevance - second.relevance > AMBIGUOUS_DELTA);
    if (isExact) {
      return {
        status: 'exact',
        code: `${entityType.toUpperCase()}_RESOLVED` as EntityResolutionResponse['code'],
        message: `${entityType} resolved`,
        entityType,
        query,
        resolved: best,
        candidates,
        suggestedActions: ['use_resolved_entity'],
      };
    }

    return {
      status: 'ambiguous',
      code: 'AMBIGUOUS_MATCH',
      message: `Multiple ${entityType} candidates match this request`,
      entityType,
      query,
      resolved: null,
      candidates,
      suggestedActions: ['ask_user_to_choose_candidate', `retry_with_${entityType}_id`],
    };
  }

  private notFound(
    entityType: 'company' | 'contact' | 'product',
    query: Record<string, string | undefined>,
    message?: string,
  ): EntityResolutionResponse {
    return {
      status: 'not_found',
      code: `${entityType.toUpperCase()}_NOT_FOUND` as EntityResolutionResponse['code'],
      message: message ?? `${entityType} not found`,
      entityType,
      query,
      resolved: null,
      candidates: [],
      suggestedActions: [`create_${entityType}`, 'ask_user_for_more_details'],
    };
  }
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function tokenOverlapScore(value: string, query: string): number {
  const valueTokens = new Set(value.split(' ').filter(Boolean));
  const queryTokens = query.split(' ').filter(Boolean);
  if (queryTokens.length === 0) return 0;
  const matched = queryTokens.filter((token) => valueTokens.has(token)).length;
  return matched / queryTokens.length;
}
