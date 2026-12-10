import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ProcurementService } from '../procurement/procurement.service';
import { AuthService } from '../auth/auth.service';
import { encryptEmailCredential } from '../email/email-credential-envelope';
import { loadEmailCredentialKeyringFromEnv } from '../email/email-credential-vault.service';
import { readExternalEmailRestoreGeneration } from '../email/email-installation-security.service';
import { DEFAULT_ROLE_CATALOG, hashPassword } from '../auth/auth.seed';
import type { PermissionCode } from '../auth/auth.types';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import type { QuotationRevision } from '../quotations/quotations.types';

export interface TestSetupResult {
  tenantId: string;
  slug: string;
  adminLogin: string;
  adminPassword: string;
}

export interface TestUserRecord {
  userId: string;
  login: string;
  password: string;
  role: string;
}

export interface U15CommercialFixtures {
  tenantId: string;
  salesManagerToken: string;
  salesManagerUserId: string;
  salesManagerRoleCode: string;
  approverToken: string;
  approverUserId: string;
  approverRoleCode: string;
  viewerToken: string;
  viewerUserId: string;
  viewerRoleCode: string;
  quotationId: string;
  quotationNo: string;
  revisionId: string;
  revisionNo: 1;
  revisionSnapshotHash: string;
  customerName: string;
  customerCompanyId: string;
  buyerEmail: string;
  senderEmail: string | null;
  smtpConfigured: boolean;
  smtpIdentityId: string | null;
  productId: string;
  productSku: string;
  productName: string;
  pricingRuleId: string;
  currencyCode: 'EUR';
  expected: {
    quantity: 3;
    costPrice: 'EUR 600.00';
    unitPrice: 'EUR 630.00';
    lineTotal: 'EUR 1890.00';
    totalAmount: 'EUR 1890.00';
    marginPct: 4.76;
    approvalRequired: true;
    approvalState: 'required';
  };
}

export interface QuotationVatFixtures {
  tenantId: string;
  managerToken: string;
  viewerToken: string;
  manualRuleId: string;
  customerRuleId: string;
  countryRuleId: string;
  inactiveRuleId: string;
  draft: { quotationId: string; quotationNo: string; historicalSnapshotHash: string };
  surfaces: Array<{
    kind: 'domestic' | 'export' | 'undetermined';
    quotationId: string;
    quotationNo: string;
    revisionId: string;
    revisionNo: number;
    revisionSnapshotHash: string;
    companyId: string;
    companyName: string;
    portalEmail: string;
    portalPassword: string;
  }>;
}

export interface U11ReferencePortalFixtures {
  generatedDocumentId: string;
  trialNo: string;
  tenantId: string;
  portalEmail: string;
  portalPassword: string;
  suspendedEmail: string;
  suspendedPassword: string;
  companyName: string;
  otherCompanyName: string;
  quotationId: string;
  quotationNo: string;
  orderId: string;
  orderNo: string;
  shipmentId: string;
  shipmentNo: string;
  balanceReference: string;
  fiscalDocumentNo: string;
  otherQuotationNo: string;
  otherOrderNo: string;
  otherShipmentNo: string;
  otherBalanceReference: string;
  otherFiscalDocumentNo: string;
}

export const U15_SMTP_FIXTURE_ENV = [
  'U15_SMTP_HOST',
  'U15_SMTP_PORT',
  'U15_SMTP_USER',
  'U15_SMTP_PASSWORD',
  'U15_SMTP_FROM_EMAIL',
] as const;

interface U15SmtpFixtureConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  fromEmail: string;
  fromName: string;
}

function readU15SmtpFixtureConfig(): U15SmtpFixtureConfig | null {
  const values = U15_SMTP_FIXTURE_ENV.map((name) => process.env[name]?.trim());
  if (values.every((value) => !value)) return null;
  if (values.some((value) => !value)) {
    throw new ServiceUnavailableException(
      `U15 SMTP fixture requires ${U15_SMTP_FIXTURE_ENV.join(', ')}`,
    );
  }

  const [host, portText, user, password, fromEmail] = values as [
    string,
    string,
    string,
    string,
    string,
  ];
  const normalizedHost = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['127.0.0.1', 'localhost', '::1'].includes(normalizedHost)) {
    throw new ServiceUnavailableException(
      'U15 SMTP fixture accepts loopback hosts only',
    );
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ServiceUnavailableException(
      'U15_SMTP_PORT must be an integer between 1 and 65535',
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) {
    throw new ServiceUnavailableException(
      'U15_SMTP_FROM_EMAIL must be a valid email address',
    );
  }

  return {
    host,
    port,
    user,
    password,
    fromEmail,
    fromName: process.env.U15_SMTP_FROM_NAME?.trim() || 'U15 Sales Manager',
  };
}

const ROLE_PERMISSIONS: Record<string, PermissionCode[]> = {
  director: [
    'dashboard.read',
    'settings.read',
    'companies.read',
    'products.read',
    'inbox.read',
    'rfq.read',
    'quotation.read',
    'quotation.manage',
    'sales_order.read',
    'sales_order.manage',
    'sales_order.approve',
    'purchase_order.read',
    'shipment.read',
    'inventory.read',
    'balances.read',
    'ai.use',
    'trial.read',
    'trial.write',
    'claim.read',
    'claim.write',
    'users.read',
    'settings.manage',
    'compliance.manage',
    'price_list.import',
    'pricing.manage',
    'landed_cost.manage',
    'email.send',
  ],
  commercial_director: [
    'dashboard.read',
    'companies.read',
    'products.read',
    'inbox.read',
    'rfq.read',
    'quotation.read',
    'quotation.manage',
    'sales_order.read',
    'sales_order.manage',
    'sales_order.approve',
    'inventory.read',
    'balances.read',
    'ai.use',
    'trial.read',
    'trial.write',
    'claim.read',
    'claim.write',
    'price_list.import',
    'pricing.manage',
    'landed_cost.manage',
    'email.send',
    'compliance.manage',
  ],
  sales_manager: [
    'dashboard.read',
    'companies.read',
    'products.read',
    'inbox.read',
    'rfq.read',
    'quotation.read',
    'quotation.manage',
    'sales_order.read',
    'sales_order.manage',
    'inventory.read',
    'ai.use',
    'trial.read',
    'trial.write',
    'claim.read',
    'claim.write',
    'email.send',
  ],
  purchaser: [
    'dashboard.read',
    'companies.read',
    'products.read',
    'inbox.read',
    'rfq.read',
    'purchase_order.read',
    'shipment.read',
    'inventory.read',
    'ai.use',
    'claim.read',
    'claim.write',
    'price_list.import',
    'landed_cost.manage',
  ],
  logistician: [
    'dashboard.read',
    'inbox.read',
    'shipment.read',
    'inventory.read',
    'ai.use',
    'claim.read',
  ],
  accountant: ['dashboard.read', 'inventory.read', 'balances.read', 'ai.use'],
  technologist: ['dashboard.read', 'products.read', 'inventory.read', 'ai.use'],
};

@Injectable()
export class TestUtilsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rfqsService: RfqsService,
    private readonly logisticsService: LogisticsService,
    private readonly procurementService: ProcurementService,
    private readonly authService: AuthService,
  ) {}

  async setupQuotationVat(): Promise<QuotationVatFixtures> {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException('VAT fixtures require a database connection');
    }
    const tenantId = randomUUID();
    const suffix = tenantId.slice(0, 8);
    const managerId = randomUUID();
    const productId = randomUUID();
    const productName = `FEAT-141 VAT spindle ${suffix}`;
    const manualRuleId = randomUUID();
    const customerRuleId = randomUUID();
    const countryRuleId = randomUUID();
    const inactiveRuleId = randomUUID();
    const now = new Date();
    const users = [
      { id: managerId, kind: 'manager', permissions: ['dashboard.read', 'companies.read', 'users.read', 'products.read', 'quotation.read', 'quotation.manage'] },
      { id: randomUUID(), kind: 'viewer', permissions: ['dashboard.read', 'companies.read', 'quotation.read'] },
    ].map((user) => ({
      ...user, login: `feat141-${user.kind}-${tenantId}@e2e.test`,
      password: randomUUID(), role: `feat141_${user.kind}_${tenantId}`,
    }));
    const cases = (['draft', 'domestic', 'export', 'undetermined'] as const).map((kind) => {
      const quotationId = randomUUID();
      const companyId = randomUUID();
      const quotationNo = `QT-FEAT141-${kind.toUpperCase()}-${suffix}`;
      const lineId = randomUUID();
      const snapshot: QuotationRevision = {
        revisionId: `${quotationId}-r1`, revisionNo: 1, status: 'sent',
        createdAt: now.toISOString(), sentAt: now.toISOString(), currencyCode: 'USD',
        exchangeRateAtQuote: '4.000000', validUntil: '2099-12-31',
        incoterm: 'EXW', paymentTerms: 'Net 30', subtotal: 'USD 995.00', totalAmount: 'USD 995.00',
        lines: [{
          id: lineId, productId, requestedText: productName, productName, quantity: 1,
          uom: 'pcs', costPrice: 'USD 700.00', unitPrice: 'USD 995.00', lineTotal: 'USD 995.00',
          marginBand: 'healthy', marginPct: 29.648241, floorBreached: false, pricingBasisSource: 'catalog_product',
        }],
        layoutRows: [{ type: 'product', lineId }],
        vat: {
          basis: kind === 'draft' ? 'rule_override' : kind,
          ruleId: kind === 'draft' ? manualRuleId : kind === 'domestic' ? countryRuleId : null,
          label: kind === 'export' ? 'Export 0%' : kind === 'undetermined' ? '' : 'VAT 18%',
          ratePct: kind === 'export' || kind === 'undetermined' ? 0 : 18,
          resolvedAt: now.toISOString(),
        },
      };
      const current: QuotationRevision = kind === 'draft' ? {
        ...snapshot, revisionId: `${quotationId}-r2`, revisionNo: 2,
        status: 'draft', sentAt: null, vat: undefined,
      } : snapshot;
      return {
        kind, quotationId, quotationNo, companyId, companyName: `VAT ${kind} ${suffix}`,
        portalEmail: `feat141-${kind}-${tenantId}@customer.e2e.test`,
        portalPassword: randomUUID(), snapshot, current,
      };
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.tenant.create({ data: {
        id: tenantId, name: `FEAT-141 VAT ${suffix}`, slug: `feat141-vat-${tenantId}`,
        country: 'IL', defaultLocale: 'en', defaultCurrency: 'USD', activeCurrencies: ['USD', 'ILS'],
        trialEndsAt: new Date(now.getTime() + 30 * 24 * 3600 * 1000),
        status: 'trial_active', isTestTenant: true, onboardingCompleted: true,
      } });
      for (const user of users) {
        await tx.authRole.create({ data: {
          code: user.role, tenantId, displayName: `VAT ${user.kind}`,
          description: 'Disposable FEAT-141 VAT fixture role',
          permissionsJson: user.permissions, isSystem: false,
        } });
        await tx.authUser.create({ data: {
          id: user.id, tenantId, login: user.login, email: user.login,
          displayName: `VAT ${user.kind}`, passwordHash: hashPassword(user.password),
          rolesJson: [user.role], permissionsJson: user.permissions, isActive: true,
        } });
      }
      for (const rule of [
        { id: manualRuleId, countryCode: '*', ruleType: 'standard', rate: 0.18, label: 'Manual VAT 18%', isDefault: false, isActive: true },
        { id: customerRuleId, countryCode: 'IL', ruleType: 'reduced', rate: 0.05, label: 'Customer VAT 5%', isDefault: false, isActive: true },
        { id: countryRuleId, countryCode: 'IL', ruleType: 'standard', rate: 0.18, label: 'VAT 18%', isDefault: true, isActive: true },
        { id: inactiveRuleId, countryCode: 'IL', ruleType: 'reduced', rate: 0.05, label: 'Unavailable VAT 5%', isDefault: false, isActive: false },
      ]) await tx.vatRule.create({ data: { ...rule, tenantId } });
      await tx.catalogProduct.create({ data: {
        id: productId, tenantId, internalCode: `VAT-${suffix}`, defaultName: productName,
        baseUomCode: 'pcs', costPrice: 700, costCurrencyCode: 'USD',
        lifecycleStatus: 'active', completenessScore: 100, isActive: true,
      } });
      for (const entry of cases) {
        await tx.crmCompany.create({ data: {
          id: entry.companyId, tenantId, legalName: entry.companyName, displayName: entry.companyName,
          countryCode: entry.kind === 'export' ? 'DE' : 'IL',
          vatRuleId: entry.kind === 'draft' ? customerRuleId : entry.kind === 'undetermined' ? inactiveRuleId : null,
          communicationLanguage: 'en', isActive: true,
        } });
        await tx.crmCompanyRole.create({ data: { id: randomUUID(), companyId: entry.companyId, roleType: 'customer' } });
        await tx.salesQuotation.create({ data: {
          id: entry.quotationId, tenantId, quotationNo: entry.quotationNo,
          status: entry.current.status, currentRevisionNo: entry.current.revisionNo,
          requesterCompanyId: entry.companyId, requesterCompanyName: entry.companyName,
          responsibleUserName: 'VAT manager', currencyCode: 'USD', totalAmount: 'USD 995.00',
          validUntil: entry.current.validUntil, vatRuleId: null, approvalRequired: false,
          approvalState: 'not required', notes: 'Disposable FEAT-141 fixture; sent state is harness-only, no delivery.',
          documentStatusLegal: entry.current.status === 'sent' ? 'sent' : 'draft',
          ...(entry.current.status === 'sent' ? { documentSentAt: now, deliveryState: 'legacy_unverified', sentAt: now, sentByUserId: managerId } : {}),
          revisionsJson: (entry.kind === 'draft' ? [entry.snapshot, entry.current] : [entry.current]) as unknown as Prisma.InputJsonValue,
          timelineJson: [],
        } });
        if (entry.kind !== 'draft') await tx.portalUser.create({ data: {
          id: randomUUID(), email: entry.portalEmail, passwordHash: hashPassword(entry.portalPassword), name: 'VAT Portal Buyer',
          tenants: { create: {
            id: randomUUID(), tenantId, companyId: entry.companyId, companyName: entry.companyName,
            canPlaceOrders: false, lang: 'en', status: 'active', joinedAt: now,
          } },
        } });
      }
    });

    try {
      await this.authService.reloadFromDb();
      // Settle both logins before compensation, as in the existing U15 fixture.
      const logins = await Promise.allSettled(users.map((user) => this.authService.login({
        login: user.login, password: user.password, tenantId,
      })));
      const failed = logins.find((result) => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
      const token = (index: number) => {
        const result = logins[index];
        if (!result || result.status !== 'fulfilled') throw new Error('VAT fixture login did not complete');
        return result.value.token;
      };
      const draft = cases[0]!;
      return {
        tenantId, managerToken: token(0), viewerToken: token(1), manualRuleId, customerRuleId, countryRuleId, inactiveRuleId,
        draft: { quotationId: draft.quotationId, quotationNo: draft.quotationNo, historicalSnapshotHash: quotationRevisionSnapshotHash(draft.snapshot) },
        surfaces: cases.filter((entry) => entry.kind !== 'draft').map((entry) => ({
          kind: entry.kind as 'domestic' | 'export' | 'undetermined', quotationId: entry.quotationId, quotationNo: entry.quotationNo,
          revisionId: entry.current.revisionId, revisionNo: entry.current.revisionNo,
          revisionSnapshotHash: quotationRevisionSnapshotHash(entry.current), companyId: entry.companyId,
          companyName: entry.companyName, portalEmail: entry.portalEmail, portalPassword: entry.portalPassword,
        })),
      };
    } catch (setupError) {
      try { await this.teardown(tenantId); } catch (cleanupError) {
        throw new AggregateError([setupError, cleanupError], 'VAT fixture setup failed and cleanup was incomplete');
      }
      throw setupError;
    }
  }

  async inspectQuotationVat(tenantId: string) {
    if (!this.prisma.connectionEnabled) throw new ServiceUnavailableException('VAT fixtures require a database connection');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
      throw new ForbiddenException('VAT fixture tenant ID must be a UUID');
    }
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { isTestTenant: true, slug: true } });
    if (tenant && (!tenant.isTestTenant || tenant.slug !== `feat141-vat-${tenantId}`)) {
      throw new ForbiddenException('Only owned VAT test fixtures can be inspected');
    }
    const quotations = await this.prisma.salesQuotation.findMany({
      where: { tenantId }, orderBy: { id: 'asc' },
      select: { id: true, vatRuleId: true, revisionsJson: true, approvalContextJson: true, updatedAt: true },
    });
    const [companies, users, roles, products, rules, portalMemberships, portalUsers, documents, deliveries, emailSecurityStates] = await Promise.all([
      this.prisma.crmCompany.count({ where: { tenantId } }), this.prisma.authUser.count({ where: { tenantId } }),
      this.prisma.authRole.count({ where: { tenantId } }), this.prisma.catalogProduct.count({ where: { tenantId } }),
      this.prisma.vatRule.count({ where: { tenantId } }), this.prisma.portalUserTenant.count({ where: { tenantId } }),
      this.prisma.portalUser.count({ where: { email: { endsWith: `-${tenantId}@customer.e2e.test` } } }),
      this.prisma.docGeneratedDocument.count({ where: { tenantId } }), this.prisma.salesQuotationDelivery.count({ where: { tenantId } }),
      this.prisma.emailSecurityState.count({ where: { tenantId } }),
    ]);
    return {
      quotations: quotations.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString(),
        revisionHashes: (row.revisionsJson as unknown as QuotationRevision[]).map((revision) => ({
          revisionId: revision.revisionId, revisionNo: revision.revisionNo, hash: quotationRevisionSnapshotHash(revision),
        })),
      })),
      remaining: { tenants: tenant ? 1 : 0, quotations: quotations.length, companies, users, roles, products, rules, portalMemberships, portalUsers, documents, deliveries, emailSecurityStates },
    };
  }

  async setupU15Commercial(options: { includeSmtp?: boolean } = {}): Promise<U15CommercialFixtures> {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException(
        'U15 commercial fixtures require a database connection',
      );
    }

    const smtpConfig = options.includeSmtp === false ? null : readU15SmtpFixtureConfig();
    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const salesManagerId = randomUUID();
    const approverId = randomUUID();
    const viewerId = randomUUID();
    const salesManagerRoleCode = `u15_sales_manager_${tenantId}`;
    const approverRoleCode = `u15_approver_${tenantId}`;
    const viewerRoleCode = `u15_viewer_${tenantId}`;
    const salesManagerPermissions = [
      'dashboard.read',
      'companies.read',
      'companies.write',
      'rfq.read',
      'rfq.write',
      'users.read',
      'products.read',
      'quotation.read',
      'quotation.manage',
      'sales_order.read',
      'sales_order.manage',
      'purchase_order.read',
      'balances.read',
      'tasks.read',
      'settings.read',
      'email.send',
      'pricing.margin.read',
    ] satisfies PermissionCode[];
    const approverPermissions = [
      'dashboard.read',
      'companies.read',
      'quotation.read',
      'quotation.approve',
    ] satisfies PermissionCode[];
    const viewerPermissions = [
      'dashboard.read',
      'companies.read',
      'quotation.read',
    ] satisfies PermissionCode[];
    const salesManagerLogin = `u15-sales-${suffix}@e2e.test`;
    const approverLogin = `u15-approver-${suffix}@e2e.test`;
    const viewerLogin = `u15-viewer-${suffix}@e2e.test`;
    const salesManagerPassword = randomUUID();
    const approverPassword = randomUUID();
    const viewerPassword = randomUUID();
    const quotationId = randomUUID();
    const quotationNo = `QT-U15-${suffix.toUpperCase()}`;
    const customerCompanyId = randomUUID();
    const customerName = `U15 Customer ${suffix}`;
    const buyerEmail = `buyer-${suffix}@customer.e2e.test`;
    const productId = randomUUID();
    const productSku = `U15-EUR-${suffix.toUpperCase()}`;
    const productName = `U15 EUR precision spindle ${suffix}`;
    const pricingRuleId = randomUUID();
    const smtpConnectionId = smtpConfig ? randomUUID() : null;
    const lineId = randomUUID();
    const now = new Date();
    const validUntil = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const revision: QuotationRevision = {
      revisionId: `${quotationId}-r1`,
      revisionNo: 1,
      status: 'draft',
      createdAt: now.toISOString(),
      sentAt: null,
      currencyCode: 'EUR',
      exchangeRateAtQuote: '4.000000',
      validUntil,
      incoterm: 'EXW',
      paymentTerms: 'Net 30',
      subtotal: 'EUR 1890.00',
      totalAmount: 'EUR 1890.00',
      lines: [
        {
          id: lineId,
          productId,
          requestedText: productName,
          productName,
          quantity: 3,
          uom: 'pcs',
          costPrice: 'EUR 600.00',
          unitPrice: 'EUR 630.00',
          lineTotal: 'EUR 1890.00',
          marginBand: 'thin',
          marginPct: 4.76,
          floorBreached: true,
          pricingBasisSource: 'catalog_product',
        },
      ],
      layoutRows: [{ type: 'product', lineId }],
    };
    const revisionSnapshotHash = quotationRevisionSnapshotHash(revision);

    await this.prisma.$transaction(async (tx) => {
      await tx.tenant.create({
        data: {
          id: tenantId,
          name: `U15 Commercial ${suffix}`,
          slug: `u15-commercial-${suffix}`,
          country: 'IL',
          defaultLocale: 'en',
          defaultCurrency: 'EUR',
          activeCurrencies: ['EUR', 'USD', 'ILS'],
          trialEndsAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
          status: 'trial_active',
          isTestTenant: true,
          onboardingCompleted: true,
        },
      });
      await tx.authRole.create({
        data: {
          code: salesManagerRoleCode,
          tenantId,
          displayName: 'U15 Sales Manager',
          description: 'Disposable U15 sales-manager fixture role',
          permissionsJson: salesManagerPermissions,
          isSystem: false,
        },
      });
      await tx.authRole.create({
        data: {
          code: approverRoleCode,
          tenantId,
          displayName: 'U15 Commercial Director',
          description: 'Disposable U15 quotation-approver fixture role',
          permissionsJson: approverPermissions,
          isSystem: false,
        },
      });
      await tx.authRole.create({
        data: {
          code: viewerRoleCode,
          tenantId,
          displayName: 'U15 Viewer',
          description: 'Disposable U15 read-only fixture role',
          permissionsJson: viewerPermissions,
          isSystem: false,
        },
      });
      await tx.authUser.create({
        data: {
          id: salesManagerId,
          tenantId,
          login: salesManagerLogin,
          email: salesManagerLogin,
          displayName: 'U15 Sales Manager',
          passwordHash: hashPassword(salesManagerPassword),
          rolesJson: [salesManagerRoleCode],
          permissionsJson: salesManagerPermissions,
          isActive: true,
        },
      });
      await tx.authUser.create({
        data: {
          id: approverId,
          tenantId,
          login: approverLogin,
          email: approverLogin,
          displayName: 'U15 Commercial Director',
          passwordHash: hashPassword(approverPassword),
          rolesJson: [approverRoleCode],
          permissionsJson: approverPermissions,
          isActive: true,
        },
      });
      await tx.authUser.create({
        data: {
          id: viewerId,
          tenantId,
          login: viewerLogin,
          email: viewerLogin,
          displayName: 'U15 Viewer',
          passwordHash: hashPassword(viewerPassword),
          rolesJson: [viewerRoleCode],
          permissionsJson: viewerPermissions,
          isActive: true,
        },
      });
      const company = await tx.crmCompany.create({
        data: {
          id: customerCompanyId,
          tenantId,
          legalName: customerName,
          displayName: customerName,
          countryCode: 'DE',
          managerName: 'U15 Sales Manager',
          managerUserId: salesManagerId,
          communicationLanguage: 'en',
          isActive: true,
        },
      });
      await tx.crmCompanyRole.create({
        data: { id: randomUUID(), companyId: company.id, roleType: 'customer' },
      });
      await tx.crmContact.create({
        data: {
          id: randomUUID(),
          companyId: company.id,
          fullName: 'U15 Buyer',
          email: buyerEmail,
          communicationLanguage: 'en',
          isPrimary: true,
          isActive: true,
        },
      });
      await tx.catalogProduct.create({
        data: {
          id: productId,
          tenantId,
          internalCode: productSku,
          defaultName: productName,
          description: 'Disposable U15 EUR catalog fixture',
          baseUomCode: 'pcs',
          costPrice: 600,
          costCurrencyCode: 'EUR',
          lifecycleStatus: 'active',
          completenessScore: 100,
          isActive: true,
        },
      });
      await tx.pricingRule.create({
        data: {
          id: pricingRuleId,
          tenantId,
          name: `U15 client low-margin markup ${suffix}`,
          scopeType: 'client',
          scopeValue: company.id,
          ruleType: 'markup_pct',
          ruleValue: 5,
          currencyCode: null,
          priority: 100,
          isActive: true,
          notes:
            'Deterministic U15 fixture: EUR 600 cost + 5% markup = EUR 630.',
          createdBy: salesManagerId,
        },
      });
      if (smtpConfig && smtpConnectionId) {
        const keyring = loadEmailCredentialKeyringFromEnv();
        const context = { tenantId, connectorId: smtpConnectionId, provider: 'SMTP_IMAP',
          credentialType: 'SMTP_IMAP_PASSWORDS', purpose: 'mail-access' } as const;
        const envelope = encryptEmailCredential({
          version: 1, smtpPassword: smtpConfig.password, imapPassword: smtpConfig.password,
        }, context, keyring);
        await tx.emailConnector.create({ data: {
          id: smtpConnectionId, tenantId, provider: context.provider,
          providerTenantId: `smtp:${smtpConfig.host}:${smtpConfig.port}|imap:${smtpConfig.host}:993`,
          providerSubject: smtpConfig.user, providerMailboxId: smtpConfig.fromEmail,
          canonicalEmail: smtpConfig.fromEmail, verifiedAliases: [smtpConfig.fromEmail],
          ownership: 'PERSONAL', personalOwnerUserId: salesManagerId,
          authorizedByUserId: salesManagerId, authorizedByLogin: salesManagerLogin,
          lifecycle: 'ACTIVE', readHealth: 'BLOCKED', readHealthCode: 'SMTP_IMAP_READ_PAUSED',
          sendHealth: 'HEALTHY', credentialGeneration: 1, lifecycleGeneration: 1,
          restoreGeneration: readExternalEmailRestoreGeneration(),
        } });
        await tx.emailSmtpImapProfile.create({ data: {
          tenantId, connectorId: smtpConnectionId, provider: context.provider,
          smtpHost: smtpConfig.host, smtpPort: smtpConfig.port, smtpUser: smtpConfig.user,
          smtpSecurityMode: 'IMPLICIT_TLS', imapHost: smtpConfig.host, imapPort: 993,
          imapSecurityMode: 'IMPLICIT_TLS', imapUser: smtpConfig.user,
          fromEmail: smtpConfig.fromEmail, fromName: smtpConfig.fromName, readPollPaused: true,
          consecutiveReadErrors: 10, lastReadErrorCode: 'U15_SEND_ONLY', lastReadErrorAt: new Date(),
        } });
        await tx.emailConnectorCredential.create({ data: {
          tenantId, connectorId: smtpConnectionId, credentialType: context.credentialType,
          purpose: context.purpose, envelope, envelopeVersion: 1, keyId: keyring.currentKeyId, generation: 1,
        } });
      }
      await tx.salesQuotation.create({
        data: {
          id: quotationId,
          tenantId,
          quotationNo,
          status: 'draft',
          currentRevisionNo: 1,
          requesterCompanyName: customerName,
          requesterCompanyId: company.id,
          responsibleUserName: 'U15 Sales Manager',
          currencyCode: 'EUR',
          totalAmount: 'EUR 1890.00',
          validUntil,
          notes: 'Disposable PostgreSQL fixture for BUG-111/U15.',
          approvalRequired: true,
          approvalState: 'required',
          customerMessage: '',
          revisionsJson: [revision] as unknown as Prisma.InputJsonValue,
          linkedSalesOrderJson: undefined,
          timelineJson: [
            {
              at: now.toISOString(),
              label: 'U15 fixture quotation created',
              actor: 'test harness',
            },
          ],
        },
      });
    });

    let salesManagerToken: string;
    let approverToken: string;
    let viewerToken: string;
    try {
      await this.authService.reloadFromDb();
      const [salesLoginResult, approverLoginResult, viewerLoginResult] =
        await Promise.allSettled([
          this.authService.login({
            login: salesManagerLogin,
            password: salesManagerPassword,
            tenantId,
          }),
          this.authService.login({
            login: approverLogin,
            password: approverPassword,
            tenantId,
          }),
          this.authService.login({
            login: viewerLogin,
            password: viewerPassword,
            tenantId,
          }),
        ]);
      if (salesLoginResult.status === 'rejected') {
        const reason: unknown = salesLoginResult.reason;
        throw reason instanceof Error
          ? reason
          : new Error('U15 sales manager login failed', { cause: reason });
      }
      if (approverLoginResult.status === 'rejected') {
        const reason: unknown = approverLoginResult.reason;
        throw reason instanceof Error
          ? reason
          : new Error('U15 approver login failed', { cause: reason });
      }
      if (viewerLoginResult.status === 'rejected') {
        const reason: unknown = viewerLoginResult.reason;
        throw reason instanceof Error
          ? reason
          : new Error('U15 viewer login failed', { cause: reason });
      }
      salesManagerToken = salesLoginResult.value.token;
      approverToken = approverLoginResult.value.token;
      viewerToken = viewerLoginResult.value.token;
    } catch (setupError) {
      try {
        await this.teardown(tenantId);
      } catch (cleanupError) {
        throw new AggregateError(
          [setupError, cleanupError],
          'U15 fixture authentication failed and tenant cleanup was incomplete',
        );
      }
      throw setupError;
    }

    return {
      tenantId,
      salesManagerToken,
      salesManagerUserId: salesManagerId,
      salesManagerRoleCode,
      approverToken,
      approverUserId: approverId,
      approverRoleCode,
      viewerToken,
      viewerUserId: viewerId,
      viewerRoleCode,
      quotationId,
      quotationNo,
      revisionId: revision.revisionId,
      revisionNo: 1,
      revisionSnapshotHash,
      customerName,
      customerCompanyId,
      buyerEmail,
      senderEmail: smtpConfig?.fromEmail ?? null,
      smtpConfigured: smtpConfig !== null,
      smtpIdentityId: smtpConnectionId ? `smtp:${smtpConnectionId}` : null,
      productId,
      productSku,
      productName,
      pricingRuleId,
      currencyCode: 'EUR',
      expected: {
        quantity: 3,
        costPrice: 'EUR 600.00',
        unitPrice: 'EUR 630.00',
        lineTotal: 'EUR 1890.00',
        totalAmount: 'EUR 1890.00',
        marginPct: 4.76,
        approvalRequired: true,
        approvalState: 'required',
      },
    };
  }

  async setupU11ReferencePortal(): Promise<U11ReferencePortalFixtures> {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException(
        'U11 reference-portal fixtures require a database connection',
      );
    }

    // Portal read/create/decision fixtures do not send email; ignore shared U15 SMTP env.
    const base = await this.setupU15Commercial({ includeSmtp: false });
    const suffix = randomUUID().slice(0, 8);
    const now = new Date();
    const dueDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const promisedDate = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const portalUserId = randomUUID();
    const portalEmail = `u11-buyer-${suffix}@customer.e2e.test`;
    const portalPassword = `U11-Portal-${randomUUID()}!`;
    const suspendedPortalUserId = randomUUID();
    const suspendedEmail = `u11-suspended-${suffix}@customer.e2e.test`;
    const suspendedPassword = `U11-Suspended-${randomUUID()}!`;
    const orderId = randomUUID();
    const orderLineId = randomUUID();
    const orderNo = `SO-U11-${suffix.toUpperCase()}`;
    const balanceReference = `AR-U11-${suffix.toUpperCase()}`;
    const balanceEntryId = randomUUID();
    const shipmentId = randomUUID();
    const shipmentLineId = randomUUID();
    const shipmentOperationId = randomUUID();
    const shipmentNo = `SHP-U11-${suffix.toUpperCase()}`;
    const fiscalDocumentNo = `TINV-U11-${suffix.toUpperCase()}`;
    const generatedDocumentId = randomUUID();
    const trialNo = `TR-U11-${suffix.toUpperCase()}`;
    // A real minimal single-page PDF; offsets are computed instead of using a fake PDF header.
    const pdfObjects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>', '<< /Length 0 >>\nstream\n\nendstream'];
    let pdfText = '%PDF-1.4\n';
    const offsets: number[] = [];
    for (const [index, object] of pdfObjects.entries()) {
      offsets.push(Buffer.byteLength(pdfText));
      pdfText += `${index + 1} 0 obj\n${object}\nendobj\n`;
    }
    const xrefOffset = Buffer.byteLength(pdfText);
    pdfText += `xref\n0 5\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    const pdfBytes = Buffer.from(pdfText);
    const otherCompanyId = randomUUID();
    const otherCompanyName = `U11 Other Customer ${suffix}`;
    const otherQuotationId = randomUUID();
    const otherQuotationNo = `QT-U11-OTHER-${suffix.toUpperCase()}`;
    const otherOrderId = randomUUID();
    const otherOrderLineId = randomUUID();
    const otherOrderNo = `SO-U11-OTHER-${suffix.toUpperCase()}`;
    const otherBalanceReference = `AR-U11-OTHER-${suffix.toUpperCase()}`;
    const otherShipmentId = randomUUID();
    const otherShipmentNo = `SHP-U11-OTHER-${suffix.toUpperCase()}`;
    const otherFiscalDocumentNo = `TINV-U11-OTHER-${suffix.toUpperCase()}`;
    const currentQuotation = await this.prisma.salesQuotation.findUnique({
      where: { id: base.quotationId },
    });
    if (!currentQuotation) {
      await this.teardown(base.tenantId);
      throw new NotFoundException('U11 source quotation fixture was not created');
    }
    const sentRevisions = (
      currentQuotation.revisionsJson as unknown as Array<Record<string, unknown>>
    ).map((revision) => ({
      ...revision,
      status: 'sent',
      sentAt: now.toISOString(),
    }));
    const otherRevisions = sentRevisions.map((revision, index) => ({
      ...revision,
      revisionId: `${otherQuotationId}-r${index + 1}`,
    }));

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.authUser.update({
          where: { id: base.salesManagerUserId },
          data: {
            rolesJson: [base.salesManagerRoleCode, 'sales_manager'],
          },
        });
        await tx.salesQuotation.update({
          where: { id: base.quotationId },
          data: {
            status: 'sent',
            approvalRequired: false,
            approvalState: 'approved',
            documentStatusLegal: 'sent',
            documentSentAt: now,
            deliveryState: 'legacy_unverified',
            sentAt: now,
            sentByUserId: base.salesManagerUserId,
            revisionsJson: sentRevisions as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.portalUser.create({
          data: {
            id: portalUserId,
            email: portalEmail,
            passwordHash: hashPassword(portalPassword),
            name: 'U11 Portal Buyer',
            tenants: {
              create: {
                id: randomUUID(),
                tenantId: base.tenantId,
                companyId: base.customerCompanyId,
                companyName: base.customerName,
                canPlaceOrders: true,
                lang: 'en',
                status: 'active',
                joinedAt: now,
              },
            },
          },
        });
        await tx.portalUser.create({
          data: {
            id: suspendedPortalUserId,
            email: suspendedEmail,
            passwordHash: hashPassword(suspendedPassword),
            name: 'U11 Suspended Buyer',
            tenants: {
              create: {
                id: randomUUID(),
                tenantId: base.tenantId,
                companyId: base.customerCompanyId,
                companyName: base.customerName,
                canPlaceOrders: false,
                lang: 'en',
                status: 'suspended',
                joinedAt: now,
              },
            },
          },
        });
        await tx.salesOrder.create({
          data: {
            id: orderId,
            tenantId: base.tenantId,
            orderNo,
            status: 'confirmed',
            companyId: base.customerCompanyId,
            customerCompanyName: base.customerName,
            responsibleUserId: base.salesManagerUserId,
            responsibleUserName: 'U11 Sales Manager',
            currencyCode: 'EUR',
            totalAmount: 'EUR 500.00',
            promisedDate,
            linkedQuotationNo: '',
            linkedRfqNo: '',
            paymentTerms: 'Net 30',
            incoterm: 'DAP',
            balanceSummary: 'Source-backed U11 receivable',
            nextAction: 'Track customer delivery',
            origin: 'direct',
            sourceType: 'customer_purchase_order',
            sourceReference: orderNo,
            approvalContextJson: { decision: 'approved' },
            commitmentSnapshotJson: { currencyCode: 'EUR', totalAmount: 'EUR 500.00' },
            linesJson: [
              {
                id: orderLineId,
                productId: base.productId,
                requestedText: base.productName,
                productName: base.productName,
                quantity: 2,
                uom: 'pcs',
                unitPrice: 250,
                costPrice: 200,
              },
            ],
            fulfillmentJson: {},
            linkedQuotationJson: {},
            linkedShipmentsJson: [{ id: shipmentId, shipmentNo, status: 'in_transit' }],
            timelineJson: [],
            confirmedAt: now,
            confirmedByUserId: base.salesManagerUserId,
            pricesLockedAt: now,
          },
        });
        await tx.finBalanceEntry.create({
          data: {
            id: balanceEntryId,
            tenantId: base.tenantId,
            companyId: base.customerCompanyId,
            companyName: base.customerName,
            kind: 'receivable',
            referenceType: 'sales_order',
            referenceNo: balanceReference,
            currencyCode: 'EUR',
            amount: '500.00',
            dueDate,
            status: 'overdue',
            note: 'Source-backed U11 customer obligation',
            sourceSalesOrderId: orderId,
            reconciliationJson: { source: 'sales_order_confirmation' },
            originalAmount: '500.00',
            openAmount: '300.00',
            settledAmount: '200.00',
          },
        });
        await tx.finBalanceEvent.create({
          data: {
            id: randomUUID(),
            tenantId: base.tenantId,
            balanceEntryId,
            eventType: 'settled',
            signedAmount: '-200.00',
            currencyCode: 'EUR',
            openAmountAfter: '300.00',
            sourceType: 'bank_reconciliation',
            sourceId: `bank-u11-${suffix}`,
            sourceNo: `PAY-U11-${suffix.toUpperCase()}`,
            actorUserId: base.salesManagerUserId,
            actorName: 'U11 Finance Fixture',
            occurredAt: now,
            detailJson: { evidence: 'disposable PostgreSQL fixture' },
          },
        });
        await tx.logShipment.create({
          data: {
            id: shipmentId,
            tenantId: base.tenantId,
            shipmentNo,
            status: 'in_transit',
            routeLabel: 'Hamburg → Tel Aviv',
            logisticsOwner: 'U11 Logistician',
            linkedSalesOrderNo: orderNo,
            etaDate: promisedDate,
            trackingRef: `TRK-U11-${suffix.toUpperCase()}`,
            mode: 'air',
            carrierName: 'U11 Carrier',
            fromLocation: 'Hamburg, DE',
            toLocation: 'Tel Aviv, IL',
            customsState: 'cleared',
            completionSummary: '',
            nextAction: 'Await customer delivery',
            milestonesJson: [],
            loadsJson: [],
            receiptsJson: [],
            summaryJson: {},
            timelineJson: [],
            direction: 'outbound',
            sourceSalesOrderId: orderId,
          },
        });
        await tx.logShipmentLine.create({
          data: {
            id: shipmentLineId,
            tenantId: base.tenantId,
            shipmentId,
            sourceSalesOrderLineId: orderLineId,
            productId: base.productId,
            description: base.productName,
            quantity: '2.000000',
            customerDispatchedQty: '2.000000',
            uom: 'pcs',
            status: 'customer_dispatched',
            sourceEvidenceJson: { sourceSalesOrderId: orderId, sourceSalesOrderLineId: orderLineId },
          },
        });
        await tx.logShipmentOperation.create({
          data: {
            id: shipmentOperationId,
            tenantId: base.tenantId,
            kind: 'customer_dispatch',
            shipmentId,
            actorUserId: base.salesManagerUserId,
            operationKeyHash: this.fixtureHash(`u11-shipment-${suffix}`),
            requestHash: this.fixtureHash(`u11-shipment-request-${suffix}`),
            responseJson: { shipmentId, shipmentLineId },
          },
        });
        await tx.logShipmentEvent.create({
          data: {
            id: randomUUID(),
            tenantId: base.tenantId,
            shipmentId,
            shipmentLineId,
            operationId: shipmentOperationId,
            eventType: 'customer_dispatched',
            quantity: '2.000000',
            fromBucket: 'allocated',
            toBucket: 'customer_transit',
            location: 'Hamburg, DE',
            note: 'Source-backed dispatch event',
            evidenceJson: { trackingRef: `TRK-U11-${suffix.toUpperCase()}` },
            actorUserId: base.salesManagerUserId,
            actorName: 'U11 Logistician',
            occurredAt: now,
          },
        });
        await tx.crmCompany.update({ where: { id: base.customerCompanyId }, data: { managerUserId: base.salesManagerUserId } });
        await tx.trialCase.create({ data: {
          tenantId: base.tenantId, caseNo: trialNo, status: 'open', clientCompanyId: base.customerCompanyId,
          clientCompanyName: base.customerName, responsibleUser: 'fixture', issuedAt: now, timelineJson: [],
          items: { create: [{ lineNo: 1, productName: 'Synthetic trial tool', quantity: 2, uomCode: 'pcs' }] },
        } });
        await tx.docGeneratedDocument.create({
          data: {
            id: generatedDocumentId,
            renderSnapshotJson: {
              language: 'en', documentType: 'invoice', referenceNo: orderNo,
              version: 1, generatedAt: now.toISOString(),
              ourCompany: { name: 'Synthetic U11 supplier', address: '', phone: '', email: 'u11@example.test', taxId: '' },
              counterpartyName: base.customerName, lines: [],
            },
            pdfContent: pdfBytes,
            artifactSize: pdfBytes.length,
            artifactSha256: createHash('sha256').update(pdfBytes).digest('hex'),
            tenantId: base.tenantId,
            entityType: 'sales_order',
            entityId: orderId,
            documentType: 'invoice',
            language: 'en',
            title: `Invoice for ${orderNo}`,
            htmlContent: `<p>${orderNo}</p>`,
            sendStatus: 'sent',
            sentAt: now,
            createdByLogin: 'u11-fixture',
          },
        });
        await tx.fiscalDocument.create({
          data: {
            id: randomUUID(),
            tenantId: base.tenantId,
            provider: 'u11-fixture',
            externalId: `tax-invoice-${suffix}`,
            docType: 'tax_invoice',
            docNo: fiscalDocumentNo,
            entityType: 'sales_order',
            entityId: orderId,
            entityNo: orderNo,
            companyId: base.customerCompanyId,
            companyName: base.customerName,
            currencyCode: 'EUR',
            totalAmount: '500.00',
            vatAmount: '85.00',
            issuedAt: now,
            status: 'issued',
            rawJson: { source: 'U11 disposable fixture' },
          },
        });

        const otherCompany = await tx.crmCompany.create({
          data: {
            id: otherCompanyId,
            tenantId: base.tenantId,
            legalName: otherCompanyName,
            displayName: otherCompanyName,
            countryCode: 'IL',
            managerName: 'U11 Sales Manager',
            managerUserId: base.salesManagerUserId,
            communicationLanguage: 'en',
            isActive: true,
          },
        });
        await tx.crmCompanyRole.create({
          data: { id: randomUUID(), companyId: otherCompany.id, roleType: 'customer' },
        });
        await tx.salesQuotation.create({
          data: {
            id: otherQuotationId,
            tenantId: base.tenantId,
            quotationNo: otherQuotationNo,
            status: 'sent',
            currentRevisionNo: 1,
            requesterCompanyName: otherCompanyName,
            requesterCompanyId: otherCompanyId,
            responsibleUserName: 'U11 Sales Manager',
            currencyCode: 'EUR',
            totalAmount: 'EUR 999.00',
            validUntil: promisedDate,
            approvalRequired: false,
            approvalState: 'approved',
            customerMessage: '',
            revisionsJson: otherRevisions as unknown as Prisma.InputJsonValue,
            timelineJson: [],
            documentStatusLegal: 'sent',
            documentSentAt: now,
            deliveryState: 'legacy_unverified',
            sentAt: now,
            sentByUserId: base.salesManagerUserId,
          },
        });
        await tx.salesOrder.create({
          data: {
            id: otherOrderId,
            tenantId: base.tenantId,
            orderNo: otherOrderNo,
            status: 'confirmed',
            companyId: otherCompanyId,
            customerCompanyName: otherCompanyName,
            responsibleUserId: base.salesManagerUserId,
            responsibleUserName: 'U11 Sales Manager',
            currencyCode: 'EUR',
            totalAmount: 'EUR 999.00',
            promisedDate,
            linkedQuotationNo: otherQuotationNo,
            linkedQuotationId: otherQuotationId,
            linkedRfqNo: '',
            paymentTerms: 'Net 30',
            incoterm: 'EXW',
            balanceSummary: 'Other customer data',
            nextAction: 'Not visible to portal fixture',
            linesJson: [{ id: otherOrderLineId, requestedText: 'Other customer item', productName: 'Other customer item', quantity: 1, uom: 'pcs', unitPrice: 999, costPrice: 800 }],
            fulfillmentJson: {},
            linkedQuotationJson: { quotationId: otherQuotationId },
            linkedShipmentsJson: [{ id: otherShipmentId, shipmentNo: otherShipmentNo, status: 'planned' }],
            timelineJson: [],
          },
        });
        await tx.finBalanceEntry.create({
          data: {
            id: randomUUID(),
            tenantId: base.tenantId,
            companyId: otherCompanyId,
            companyName: otherCompanyName,
            kind: 'receivable',
            referenceType: 'sales_order',
            referenceNo: otherBalanceReference,
            currencyCode: 'EUR',
            amount: '999.00',
            dueDate,
            status: 'overdue',
            note: 'Other customer data',
            sourceSalesOrderId: otherOrderId,
            originalAmount: '999.00',
            openAmount: '999.00',
            settledAmount: '0.00',
          },
        });
        await tx.logShipment.create({
          data: {
            id: otherShipmentId,
            tenantId: base.tenantId,
            shipmentNo: otherShipmentNo,
            status: 'planned',
            routeLabel: 'Hidden route',
            logisticsOwner: 'U11 Logistician',
            linkedSalesOrderNo: otherOrderNo,
            etaDate: promisedDate,
            trackingRef: `TRK-U11-OTHER-${suffix.toUpperCase()}`,
            mode: 'sea',
            carrierName: 'Hidden carrier',
            fromLocation: 'Hidden origin',
            toLocation: 'Hidden destination',
            customsState: 'pending',
            completionSummary: '',
            nextAction: 'Hidden',
            milestonesJson: [],
            loadsJson: [],
            receiptsJson: [],
            summaryJson: {},
            timelineJson: [],
            direction: 'outbound',
            sourceSalesOrderId: otherOrderId,
          },
        });
        await tx.fiscalDocument.create({
          data: {
            id: randomUUID(),
            tenantId: base.tenantId,
            provider: 'u11-fixture',
            externalId: `tax-invoice-other-${suffix}`,
            docType: 'tax_invoice',
            docNo: otherFiscalDocumentNo,
            entityType: 'sales_order',
            entityId: otherOrderId,
            entityNo: otherOrderNo,
            companyId: otherCompanyId,
            companyName: otherCompanyName,
            currencyCode: 'EUR',
            totalAmount: '999.00',
            issuedAt: now,
            status: 'issued',
            rawJson: { source: 'U11 other-company fixture' },
          },
        });
      });

      return {
        tenantId: base.tenantId,
        generatedDocumentId,
        trialNo,
        portalEmail,
        portalPassword,
        suspendedEmail,
        suspendedPassword,
        companyName: base.customerName,
        otherCompanyName,
        quotationId: base.quotationId,
        quotationNo: base.quotationNo,
        orderId,
        orderNo,
        shipmentId,
        shipmentNo,
        balanceReference,
        fiscalDocumentNo,
        otherQuotationNo,
        otherOrderNo,
        otherShipmentNo,
        otherBalanceReference,
        otherFiscalDocumentNo,
      };
    } catch (setupError) {
      try {
        await this.teardown(base.tenantId);
      } catch (cleanupError) {
        throw new AggregateError(
          [setupError, cleanupError],
          'U11 fixture setup failed and tenant cleanup was incomplete',
        );
      }
      throw setupError;
    }
  }

  private fixtureHash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  async setup(): Promise<TestSetupResult> {
    const slug = `e2e-test-${randomUUID().slice(0, 8)}`;
    const adminLogin = `admin-${slug}@e2e.test`;
    const adminPassword = randomUUID();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenant = await (this.prisma.tenant as any).create({
      data: {
        name: `E2E Test Tenant ${slug}`,
        slug,
        country: 'IL',
        defaultLocale: 'en',
        defaultCurrency: 'USD',
        activeCurrencies: ['USD', 'EUR', 'ILS'],
        trialEndsAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
        status: 'trial_active',
        isTestTenant: true,
        onboardingCompleted: true,
      },
    });

    const adminPermissions = DEFAULT_ROLE_CATALOG.find(
      (role) => role.code === 'system_admin',
    )?.permissions;
    if (!adminPermissions) {
      throw new Error('system_admin role catalog is missing');
    }

    await this.prisma.authUser.create({
      data: {
        id: randomUUID(),
        tenantId: tenant.id,
        login: adminLogin,
        email: adminLogin,
        displayName: 'E2E Admin',
        passwordHash: hashPassword(adminPassword),
        rolesJson: ['system_admin'],
        permissionsJson: adminPermissions,
        isActive: true,
      },
    });

    // Reload auth cache so the new admin is immediately loginable.
    await this.authService.reloadFromDb();

    return { tenantId: tenant.id, slug, adminLogin, adminPassword };
  }

  /**
   * Create one staff user per non-admin role (director → technologist).
   * All users are created with direct passwords (no invite flow).
   * Returns a map of role → { userId, login, password }.
   */
  async setupTestUsers(
    tenantId: string,
  ): Promise<Record<string, TestUserRecord>> {
    const result: Record<string, TestUserRecord> = {};

    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      const id = randomUUID();
      const suffix = tenantId.slice(0, 8);
      const login = `${role.replace('_', '-')}-${suffix}@e2e.test`;
      const password = randomUUID();

      await this.prisma.authUser.create({
        data: {
          id,
          tenantId,
          login,
          email: login,
          displayName: `E2E ${role}`,
          passwordHash: hashPassword(password),
          rolesJson: [role],
          permissionsJson: permissions,
          isActive: true,
        },
      });

      result[role] = { userId: id, login, password, role };
    }

    // Reload auth cache so the new users are immediately loginable.
    await this.authService.reloadFromDb();

    return result;
  }

  async teardown(tenantId: string): Promise<void> {
    const tenantAttachmentDir = this.resolveTenantAttachmentDir(tenantId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tenant = await (this.prisma.tenant as any).findUnique({
      where: { id: tenantId },
      select: { isTestTenant: true },
    });

    if (tenant && !tenant.isTestTenant) {
      throw new ForbiddenException(
        'Only test tenants can be deleted via this API',
      );
    }

    const t = tenantId;
    const portalMemberships = await this.prisma.portalUserTenant.findMany({
      where: { tenantId: t },
      select: { portalUserId: true },
    });
    const portalUserIds = portalMemberships.map((entry) => entry.portalUserId);
    // Filesystem-first keeps teardown retryable: EBUSY/EPERM leaves the tenant
    // and all DB rows untouched, while a later DB failure can be retried after
    // force-removing an already-missing directory. A missing tenant is a valid
    // recovery state for legacy DB-first teardown attempts, so only the safely
    // confined tenant directory is cleaned in that case.
    this.removeTenantAttachmentDir(tenantAttachmentDir);
    if (!tenant) {
      await this.authService.reloadFromDb();
      return;
    }

    await this.prisma.$transaction(
      async (tx) => {
        // Log / audit tables (no outbound FK constraints)
        await tx.authAuditEvent.deleteMany({ where: { tenantId: t } });
        await tx.aiInteractionLog.deleteMany({ where: { tenantId: t } });
        await tx.emailSentLog.deleteMany({ where: { tenantId: t } });
        await tx.notificationLog.deleteMany({ where: { tenantId: t } });
        await tx.sysAlert.deleteMany({ where: { tenantId: t } });
        await tx.logInventoryMovement.deleteMany({ where: { tenantId: t } });
        await tx.externalSyncLog.deleteMany({ where: { tenantId: t } });
        await tx.crmActivity.deleteMany({ where: { tenantId: t } });
        await tx.attachment.deleteMany({ where: { tenantId: t } });

        // Compliance / legal
        await tx.legalAcceptance.deleteMany({ where: { tenantId: t } });
        await tx.piiAnonymizationLog.deleteMany({ where: { tenantId: t } });
        await tx.dataErasureJob.deleteMany({ where: { tenantId: t } });
        await tx.dataSubjectRequest.deleteMany({ where: { tenantId: t } });
        await tx.securityIncident.deleteMany({ where: { tenantId: t } });
        await tx.retentionPolicy.deleteMany({ where: { tenantId: t } });

        // Quotation delivery rows can point both to the quotation and to a
        // generated document. Clear the quotation's current-delivery FK first,
        // then remove delivery children before either parent table.
        await tx.salesQuotation.updateMany({
          where: { tenantId: t },
          data: {
            status: 'draft',
            deliveryState: 'not_sent',
            currentDeliveryId: null,
            sentAt: null,
            sentByUserId: null,
          },
        });
        await tx.salesQuotationDeliveryOperation.deleteMany({
          where: { tenantId: t },
        });
        await tx.salesQuotationDeliveryAttempt.deleteMany({
          where: { tenantId: t },
        });
        await tx.salesQuotationDelivery.deleteMany({ where: { tenantId: t } });

        // Docs
        await tx.docGeneratedDocument.deleteMany({ where: { tenantId: t } });
        await tx.docLinkedDocument.deleteMany({ where: { tenantId: t } });
        await tx.docDocumentTemplate.deleteMany({ where: { tenantId: t } });

        // Fiscal / VAT / finance. U18 adds restrictive relations from events,
        // operations, discrepancies, allocations and snapshots to their source
        // objects, so delete the evidence graph from leaves to roots.
        await tx.finVatRecovery.deleteMany({ where: { tenantId: t } });
        await tx.finBalanceDiscrepancy.deleteMany({ where: { tenantId: t } });
        await tx.finBalanceEvent.deleteMany({ where: { tenantId: t } });
        await tx.finBalanceOperation.deleteMany({ where: { tenantId: t } });
        await tx.fiscalDocumentOperation.deleteMany({ where: { tenantId: t } });
        await tx.fiscalDocument.deleteMany({ where: { tenantId: t } });
        await tx.finLiquiditySnapshot.deleteMany({ where: { tenantId: t } });
        await tx.landedCostAllocation.deleteMany({ where: { tenantId: t } });
        await tx.finMarginSnapshot.deleteMany({ where: { tenantId: t } });
        await tx.vatRule.deleteMany({ where: { tenantId: t } });
        await tx.finBalanceEntry.deleteMany({ where: { tenantId: t } });
        await tx.exchangeRate.deleteMany({ where: { tenantId: t } });
        await tx.landedCostEntry.deleteMany({ where: { tenantId: t } });

        // Notifications / messaging
        await tx.notificationRule.deleteMany({ where: { tenantId: t } });
        await tx.communicationPolicy.deleteMany({ where: { tenantId: t } });
        await tx.messengerUserLink.deleteMany({ where: { tenantId: t } });
        await tx.messengerConnection.deleteMany({ where: { tenantId: t } });
        await tx.smtpImapConnection.deleteMany({ where: { tenantId: t } });
        await tx.emailConnection.deleteMany({ where: { tenantId: t } });

        // Integrations
        await tx.integrationConfig.deleteMany({ where: { tenantId: t } });

        // Pricing (changelog first)
        await tx.pricingRuleChangeLog.deleteMany({ where: { tenantId: t } });
        await tx.pricingRule.deleteMany({ where: { tenantId: t } });

        // Price lists
        await tx.priceListImport.deleteMany({ where: { tenantId: t } });
        await tx.supplierPriceListProfile.deleteMany({
          where: { tenantId: t },
        });

        // Logistics ledger leaves must be removed before their restrictive
        // shipment and operation parents.
        await tx.logShipmentDiscrepancy.deleteMany({ where: { tenantId: t } });
        await tx.logShipmentEvent.deleteMany({ where: { tenantId: t } });
        await tx.logInventoryAllocation.deleteMany({ where: { tenantId: t } });
        await tx.logShipmentLine.deleteMany({ where: { tenantId: t } });
        await tx.logShipmentOperation.deleteMany({ where: { tenantId: t } });
        await tx.logShipment.deleteMany({ where: { tenantId: t } });

        // Procurement (PO → offer → inquiry; all share tenantId)
        await tx.procPurchaseOrder.deleteMany({ where: { tenantId: t } });
        await tx.procSupplierOffer.deleteMany({ where: { tenantId: t } });
        await tx.procSupplierInquiry.deleteMany({ where: { tenantId: t } });
        // Confirmed sales orders own a durable demand projection. Remove it
        // before the source sales order because the FK is intentionally RESTRICT.
        await tx.procDemandGroup.deleteMany({ where: { tenantId: t } });

        // Sales
        await tx.salesOrder.deleteMany({ where: { tenantId: t } });
        await tx.salesQuotation.deleteMany({ where: { tenantId: t } });
        // salesRfq cascades salesRfqLine
        await tx.salesRfq.deleteMany({ where: { tenantId: t } });
        // salesIntakeThread cascades salesIntakeMessage
        await tx.salesIntakeThread.deleteMany({ where: { tenantId: t } });

        // Capture evidence must be removed before controlled tasks because
        // capture_records references tasks with onDelete: NoAction.
        await tx.captureMetricEvidence.deleteMany({ where: { tenantId: t } });
        await tx.captureBaselineMetric.deleteMany({ where: { tenantId: t } });
        await tx.captureBaseline.deleteMany({ where: { tenantId: t } });
        await tx.captureOperationalLink.deleteMany({ where: { tenantId: t } });
        await tx.captureEvent.deleteMany({ where: { tenantId: t } });
        await tx.captureRecord.deleteMany({ where: { tenantId: t } });
        await tx.captureSourceRun.deleteMany({ where: { tenantId: t } });

        // Trials / claims (parents cascade items)
        await tx.trialCase.deleteMany({ where: { tenantId: t } });
        await tx.claim.deleteMany({ where: { tenantId: t } });

        // CRM (crmCompany cascades: roles, channels, contacts, product links, identifiers)
        await tx.crmCompany.deleteMany({ where: { tenantId: t } });

        // Products (cascades identifiers + supplier links; may already be gone via crm cascade)
        await tx.catalogProduct.deleteMany({ where: { tenantId: t } });

        // Tasks
        await tx.task.deleteMany({ where: { tenantId: t } });

        // References are global (no tenantId) — skip in teardown

        // Settings
        await tx.systemSettings.deleteMany({ where: { tenantId: t } });
        await tx.authRole.deleteMany({ where: { tenantId: t } });

        // Portal credentials and retry fences are tenant-scoped even though the
        // portal user itself may belong to more than one tenant.
        await tx.portalApiIdempotencyKey.deleteMany({ where: { tenantId: t } });
        await tx.portalApiToken.deleteMany({ where: { tenantId: t } });
        await tx.portalTelegramChallenge.deleteMany({ where: { tenantId: t } });
        await tx.portalTelegramBinding.deleteMany({ where: { tenantId: t } });
        await tx.portalUserTenant.deleteMany({ where: { tenantId: t } });
        if (portalUserIds.length > 0) {
          await tx.portalUser.deleteMany({
            where: { id: { in: portalUserIds }, tenants: { none: {} } },
          });
        }

        // Auth users
        await tx.authUser.deleteMany({ where: { tenantId: t } });

        // Tenant creation initializes this state through a PostgreSQL trigger.
        // It has no cascading tenant FK, so explicitly remove only the already
        // approved test tenant's state in the same cleanup transaction.
        await tx.emailSecurityState.deleteMany({ where: { tenantId: t } });

        // Finally the tenant itself
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (tx as any).tenant.delete({ where: { id: t } });
      },
      { timeout: 30_000 },
    );

    // Reload auth cache so deleted users are no longer findable in memory.
    // Without this, a login attempt after teardown would find the user in memory,
    // try to update lastLoginAt in DB, and crash with P2025.
    await this.authService.reloadFromDb();
  }

  private removeTenantAttachmentDir(tenantAttachmentDir: string): void {
    fs.rmSync(tenantAttachmentDir, { recursive: true, force: true });
  }

  private resolveTenantAttachmentDir(tenantId: string): string {
    const uploadsDir = path.resolve(
      process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads'),
    );
    const attachmentsRoot = path.resolve(uploadsDir, 'attachments');
    const candidate = path.resolve(attachmentsRoot, tenantId);
    const relative = path.relative(attachmentsRoot, candidate);
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new ForbiddenException('Invalid test tenant attachment directory');
    }
    return candidate;
  }

  /**
   * Reload the in-memory caches for RFQs, logistics, and procurement.
   * Must be called with the test tenant's auth token in context (so TenantContextService
   * resolves to the right tenant) after any direct Prisma inserts.
   */
  async reloadCaches(): Promise<void> {
    await this.authService.reloadFromDb();
    await this.rfqsService.reloadFromDb();
    await this.logisticsService.reloadFromDb();
    await this.procurementService.reloadFromDb();
  }

  /**
   * Create a minimal RFQ directly in the database (bypasses the intake-thread requirement).
   * After calling this, also call reloadCaches() so the RfqsService in-memory list picks it up.
   * Only call this on test tenants.
   */
  async createTestRfq(
    tenantId: string,
    companyId: string,
    companyName: string,
    productText: string,
  ): Promise<{ id: string; rfqNo: string }> {
    const rfqNo = `RFQ-E2E-${Date.now()}`;
    const rfq = await this.prisma.salesRfq.create({
      data: {
        id: randomUUID(),
        tenantId,
        rfqNo,
        requesterCompanyId: companyId,
        requesterCompanyName: companyName,
        responsibleUserName: 'E2E Admin',
        status: 'open',
        receivedAt: new Date(),
        timelineJson: [],
        lines: {
          create: [
            {
              id: randomUUID(),
              lineNo: 1,
              requestedText: productText,
              quantity: 10,
              uomCode: 'PCS',
            },
          ],
        },
      },
    });
    return { id: rfq.id, rfqNo: rfq.rfqNo };
  }

  /**
   * Create a shipment directly in the DB (no API endpoint for shipment creation exists).
   * After calling this, reload-caches must be called so LogisticsService picks it up.
   */
  async createTestShipment(
    tenantId: string,
    salesOrderNo: string,
    purchaseOrderNo: string,
  ): Promise<{ id: string; shipmentNo: string }> {
    const shipmentNo = `SHP-E2E-${Date.now()}`;
    const etaDate = new Date(Date.now() + 14 * 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);

    const shipment = await this.prisma.logShipment.create({
      data: {
        id: randomUUID(),
        tenantId,
        shipmentNo,
        status: 'planned',
        routeLabel: 'China → Israel',
        logisticsOwner: 'E2E Logistician',
        linkedPurchaseOrderNo: purchaseOrderNo,
        linkedSalesOrderNo: salesOrderNo,
        etaDate,
        trackingRef: `TRK-E2E-${Date.now()}`,
        mode: 'sea',
        carrierName: 'E2E Carrier',
        fromLocation: 'Shanghai, CN',
        toLocation: 'Ashdod, IL',
        customsState: 'pending',
        completionSummary: '',
        nextAction: 'Await departure',
        linkedPurchaseOrderJson: undefined,
        linkedSalesOrderJson: undefined,
        milestonesJson: [],
        loadsJson: [
          {
            loadId: randomUUID(),
            description: 'Test goods',
            quantity: 10,
            uomCode: 'PCS',
            weight: null,
            volume: null,
            dispatchedQty: 10,
            scanBarcodes: [],
          },
        ],
        receiptsJson: [],
        summaryJson: {},
        timelineJson: [],
      },
    });

    return { id: shipment.id, shipmentNo: shipment.shipmentNo };
  }

  /**
   * Create a full procurement chain: inquiry → offer → purchase order.
   * Returns all three IDs so the test can navigate to each entity.
   * After calling this, reload-caches must be called.
   */
  async createTestProcurement(
    tenantId: string,
    salesOrderNo: string,
    supplierName: string,
  ): Promise<{
    inquiryId: string;
    inquiryNo: string;
    offerId: string;
    offerNo: string;
    poId: string;
    poNo: string;
  }> {
    const ts = Date.now();
    const inquiryNo = `INQ-E2E-${ts}`;
    const offerNo = `OFF-E2E-${ts}`;
    const poNo = `PO-E2E-${ts}`;
    const etaDate = new Date(Date.now() + 21 * 24 * 3600 * 1000)
      .toISOString()
      .slice(0, 10);

    const inquiry = await this.prisma.procSupplierInquiry.create({
      data: {
        id: randomUUID(),
        tenantId,
        inquiryNo,
        status: 'sent',
        supplierCompanyName: supplierName,
        linkedOrderNo: salesOrderNo,
        responsibleUser: 'E2E Purchaser',
        requestedAt: new Date(),
        linesCount: 1,
      },
    });

    const offer = await this.prisma.procSupplierOffer.create({
      data: {
        id: randomUUID(),
        tenantId,
        offerNo,
        inquiryId: inquiry.id,
        supplierCompanyName: supplierName,
        status: 'received',
        totalAmount: '1500.00',
        currencyCode: 'USD',
        leadTimeDays: 21,
        linkedOrderNo: salesOrderNo,
      },
    });

    const po = await this.prisma.procPurchaseOrder.create({
      data: {
        id: randomUUID(),
        tenantId,
        poNo,
        status: 'confirmed',
        supplierCompanyName: supplierName,
        responsibleUser: 'E2E Purchaser',
        linkedOrderNo: salesOrderNo,
        totalAmount: '1500.00',
        etaDate,
        paymentTerms: 'Net 30',
        incoterm: 'FOB',
        nextAction: 'Await shipment',
        sourceOfferId: offer.id,
        linesJson: [
          {
            lineNo: 1,
            description: 'Test goods',
            quantity: 10,
            uomCode: 'PCS',
            unitPrice: '150.00',
            totalPrice: '1500.00',
            currencyCode: 'USD',
          },
        ],
        linkedSalesOrderJson: { orderNo: salesOrderNo },
        sourceOfferJson: { offerNo, supplierCompanyName: supplierName },
        linkedShipmentsJson: [],
        timelineJson: [],
      },
    });

    return {
      inquiryId: inquiry.id,
      inquiryNo: inquiry.inquiryNo,
      offerId: offer.id,
      offerNo: offer.offerNo,
      poId: po.id,
      poNo: po.poNo,
    };
  }

  async login(login: string, password: string): Promise<{ token: string }> {
    const response = await this.authService.login({ login, password });
    return { token: response.token };
  }

  async getPortalInviteToken(
    tenantId: string,
    email: string,
  ): Promise<{ token: string }> {
    const normalizedEmail = email.trim().toLowerCase();

    const membership = await this.prisma.portalUserTenant.findFirst({
      where: {
        tenantId,
        status: 'invited',
        inviteToken: { not: null },
        portalUser: { email: normalizedEmail },
      },
      select: { inviteToken: true },
    });

    if (!membership?.inviteToken) {
      throw new NotFoundException(
        `No pending invite found for ${normalizedEmail} in tenant ${tenantId}`,
      );
    }

    return { token: membership.inviteToken };
  }
}
