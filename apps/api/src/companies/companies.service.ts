import { isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import { assertFileTypeAllowed, ATTACHMENTS_ANY_POLICY } from '../common/upload-safety';
import { PrismaService } from '../database/prisma.service';
import { icountFinancialState } from '../integrations/icount/icount-document';
import { AuditService } from '../users/audit.service';
import {
  CompanyContact,
  CompanyListItem,
  CompanyWorkspace,
  CompanyWorkspaceView,
  UpsertCompanyContactRequest,
  UpsertCompanyRequest,
  UpdateCompanyRequest,
} from './companies.types';
import { cloneDefaultCompanies, DEFAULT_COMPANIES } from './companies.seed';
import { companyVisibilityWhere, isCompanyVisibleTo } from './company-visibility';
import { lockCompanyContacts } from './contact-erasure-lock';
import { noIdempotencyEffect } from '../common/idempotency-retention';

@Injectable()
export class CompaniesService implements OnModuleInit {
  private companies = cloneDefaultCompanies();
  private readonly updateCompanyQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    this.companies = await this.loadFromPrisma();
  }

  /**
   * Whether `actor` may see `company`. Restricted roles (sales_manager,
   * technologist) see only companies they manage, unless they also hold a
   * full-access role. Extracted from the `listCompanies` filter (FEAT-143 step
   * B) so other modules — the contracts module first — can apply the identical
   * rule to a single company loaded by id, without duplicating it.
   */
  static isVisibleTo(
    company: { managerUserId: string | null },
    actor?: AuthUser,
  ): boolean {
    return isCompanyVisibleTo(company, actor);
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    // Caller-owned transactions can commit even when their publication fails.
    // Ordinary reads must observe persisted state without action recovery first.
    this.companies = await this.loadFromPrisma();
  }

  /** Canonical visibility IDs for dependent queries, without list/search filters. */
  async listVisibleCompanyIds(actor: AuthUser): Promise<string[]> {
    await this.ensureCache();
    return this.companies
      .filter(({ company }) => CompaniesService.isVisibleTo(company, actor))
      .map(({ company }) => company.id);
  }

  async listCompanies(query?: string, roles?: string, actor?: AuthUser): Promise<CompanyListItem[]> {
    await this.ensureCache();
    const normalizeSearch = (value: string) => value.trim().toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    const normalizedQuery = query ? normalizeSearch(query) : undefined;
    const roleFilter = roles?.split(',').map((r) => r.trim().toLowerCase()).filter(Boolean);

    return this.companies
      .filter(({ company, contacts }) => {
        // Role-based visibility filter
        if (!CompaniesService.isVisibleTo(company, actor)) return false;

        if (roleFilter?.length) {
          const hasRole = company.roles.some((r) => roleFilter.includes(r.toLowerCase()));
          if (!hasRole) return false;
        }

        // Exclude E2E test companies unless the caller is explicitly searching for them.
        // E2E harness creates companies prefixed "E2E " during CI; excluding them keeps
        // real-user dropdowns clean (BUG-057).
        const isE2E = company.displayName.startsWith('E2E ') || company.legalName.startsWith('E2E ');
        if (isE2E && (!normalizedQuery || !normalizedQuery.includes('e2e'))) {
          return false;
        }

        if (!normalizedQuery) {
          return true;
        }

        return normalizeSearch([
          company.legalName,
          company.displayName,
          company.taxId,
          company.notes,
          company.manager,
          ...contacts.map((contact) => contact.fullName),
          ...contacts.map((contact) => contact.email),
        ]
          .join(' '))
          .includes(normalizedQuery);
      })
      .map(({ company }) => company);
  }

  async getCompanyWorkspace(companyId: string): Promise<CompanyWorkspace>;
  async getCompanyWorkspace(
    companyId: string,
    actor: AuthUser,
  ): Promise<CompanyWorkspaceView>;
  async getCompanyWorkspace(
    companyId: string,
    actor?: AuthUser,
  ): Promise<CompanyWorkspace | CompanyWorkspaceView> {
    await this.ensureCache();
    const company = this.companies.find(
      (entry) => entry.company.id === companyId,
    );

    if (!company || !CompaniesService.isVisibleTo(company.company, actor)) {
      throw new NotFoundException('Company not found');
    }

    // Internal service callers keep the full cached workspace. HTTP callers
    // must pass their principal and receive a permission-filtered copy. Never
    // redact the shared cache in place: one user's response must not affect a
    // later request by a user with broader permissions.
    if (!actor) return company;

    return CompaniesService.projectWorkspaceForActor(company, actor);
  }

  /** Project this supplied snapshot, including historical receipts, without a lookup. */
  static projectWorkspaceForActor<T extends CompanyWorkspace>(
    company: T,
    actor: AuthUser,
  ): Omit<T, 'salesContext' | 'procurementContext' | 'balances'> & CompanyWorkspaceView {
    const permissions = new Set(actor.permissions ?? []);
    return {
      ...company,
      salesContext: {
        ...(permissions.has('rfq.read')
          ? { activeRfqs: company.salesContext.activeRfqs }
          : {}),
        ...(permissions.has('quotation.read')
          ? { openQuotations: company.salesContext.openQuotations }
          : {}),
        ...(permissions.has('sales_order.read')
          ? { openSalesOrders: company.salesContext.openSalesOrders }
          : {}),
      },
      procurementContext: {
        ...(permissions.has('purchase_order.read')
          ? {
              activePurchaseOrders:
                company.procurementContext.activePurchaseOrders,
              supplierOffersPending:
                company.procurementContext.supplierOffersPending,
            }
          : {}),
      },
      balances: {
        ...(permissions.has('balances.read')
          ? {
              receivables: company.balances.receivables,
              payables: company.balances.payables,
            }
          : {}),
      },
    };
  }

  /**
   * HTTP callers pass their principal: a company outside the actor's canonical
   * visibility answers 404 exactly like GET /companies/:id. Internal service
   * callers (no actor) keep the unrestricted read.
   */
  async listContacts(companyId: string, actor?: AuthUser): Promise<CompanyContact[]> {
    const company = await this.getCompanyWorkspace(companyId);
    this.assertWorkspaceVisible(company, actor);
    return company.contacts;
  }

  private assertWorkspaceVisible(company: CompanyWorkspace, actor?: AuthUser): void {
    if (actor && !CompaniesService.isVisibleTo(company.company, actor)) {
      throw new NotFoundException('Company not found');
    }
  }

  async listDocuments(companyId: string, actor?: AuthUser) {
    if (!this.prismaService.connectionEnabled) {
      return { items: [] };
    }
    if (actor) await this.getCompanyWorkspace(companyId, actor);

    const tenantId = this.tenantContext.getTenantId();
    const docs = await this.prismaService.fiscalDocument.findMany({
      where: { companyId, tenantId },
      orderBy: { issuedAt: 'desc' },
      take: 200,
      select: {
        id: true,
        docType: true,
        docNo: true,
        issuedAt: true,
        totalAmount: true,
        currencyCode: true,
        pdfUrl: true,
        provider: true,
        status: true,
        updatedAt: true,
        rawJson: true,
      },
    });

    return {
      items: docs.map((doc) => ({
        id: doc.id,
        docType: doc.docType,
        docNo: doc.docNo,
        issuedAt: doc.issuedAt.toISOString(),
        totalAmount: doc.totalAmount.toString(),
        currencyCode: doc.currencyCode,
        pdfUrl: doc.pdfUrl,
        provider: doc.provider,
        status: doc.status,
        updatedAt: doc.updatedAt.toISOString(),
        financialState: doc.provider === 'icount' ? icountFinancialState(doc.rawJson) : undefined,
      })),
    };
  }

  private eligibleManagerWhere(): Prisma.AuthUserWhereInput {
    return {
      tenantId: this.tenantContext.getTenantId(),
      isActive: true,
      principalType: 'human',
      portalCompanyId: null,
      portalRole: null,
      OR: [
        { rolesJson: { equals: Prisma.AnyNull } },
        {
          NOT: [
            { rolesJson: { array_contains: ['customer_viewer'] } },
            { rolesJson: { array_contains: ['customer_manager'] } },
          ],
        },
      ],
    };
  }

  async managerOptions(actor: AuthUser, query = '') {
    if (typeof query !== 'string') throw new BadRequestException('Invalid directory search');
    if (actor.tenantId !== this.tenantContext.getTenantId() || actor.portalCompanyId || actor.portalRole) {
      throw new ForbiddenException();
    }
    if (!this.prismaService.connectionEnabled)
      throw new ServiceUnavailableException('Employee directory unavailable');
    const own = companyVisibilityWhere(actor).managerUserId;
    const items = await this.prismaService.authUser.findMany({
      where: {
        ...this.eligibleManagerWhere(),
        ...(own && { id: actor.id }),
        displayName: { contains: query.trim().slice(0, 120), mode: 'insensitive' },
      },
      select: { id: true, displayName: true, position: true },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
      take: 30,
    });
    return { items, selfOnly: Boolean(own) };
  }

  private async setCompanyManager(
    company: CompanyWorkspace['company'],
    id: string | null,
    client: Prisma.TransactionClient | PrismaService,
  ) {
    if (id === null) {
      company.managerUserId = null;
      company.manager = '';
      return;
    }
    if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
      throw noIdempotencyEffect(new BadRequestException('Invalid manager ID'));
    }
    if (!this.prismaService.connectionEnabled)
      throw new ServiceUnavailableException('Employee directory unavailable');
    const manager = await client.authUser.findFirst({
      where: { ...this.eligibleManagerWhere(), id },
      select: { id: true, displayName: true },
    });
    if (!manager) throw noIdempotencyEffect(new BadRequestException('The selected employee is unavailable'));
    company.managerUserId = manager.id;
    company.manager = manager.displayName;
  }

  async createCompany(input: UpsertCompanyRequest, actor: AuthUser): Promise<CompanyWorkspace> {
    const restricted = companyVisibilityWhere(actor).managerUserId !== undefined;
    const requestedId = input.managerUserId === null && restricted ? actor.id : input.managerUserId;
    if (restricted && requestedId !== undefined && requestedId !== actor.id)
      throw new ForbiddenException('Only your own assignment is available');
    const workspace = this.buildCompanyWorkspace(randomUUID(), this.normalizeCompanyCreateInput(input));
    if (requestedId !== undefined && this.prismaService.connectionEnabled) {
      await this.prismaService.$transaction(async (tx) => {
        await this.setCompanyManager(workspace.company, requestedId, tx);
        await this.persistCompany(workspace, tx);
      });
    } else {
      if (requestedId !== undefined)
        await this.setCompanyManager(workspace.company, requestedId, this.prismaService);
      await this.persistCompany(workspace);
    }
    this.publishCommittedCompany(workspace);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'company.created',
      entityType: 'company',
      entityId: workspace.company.id,
      entityLabel: workspace.company.displayName,
      detail: { roles: workspace.company.roles },
    });
    return workspace;
  }

  normalizeCompanyCreateInput(input: UpsertCompanyRequest): UpsertCompanyRequest {
    // Mirror missing name across legal/display so docs and UI both have a value.
    const legal = input.legalName?.trim();
    const display = input.displayName?.trim();
    if (!legal && !display) {
      throw new BadRequestException('At least one of legalName or displayName is required');
    }
    if (!legal && display) input = { ...input, legalName: display };
    if (!display && legal) input = { ...input, displayName: legal };
    const normalized = this.buildCompanyWorkspace('', input).company;
    return { legalName: normalized.legalName, displayName: normalized.displayName,
      countryCode: normalized.countryCode, taxId: normalized.taxId, manager: normalized.manager,
      city: normalized.city, notes: normalized.notes, roles: normalized.roles,
      isActive: normalized.isActive, creditLimit: normalized.creditLimit as string | null,
      creditLimitCurrency: normalized.creditLimitCurrency, defaultPaymentTerms: normalized.defaultPaymentTerms,
      defaultIncoterm: normalized.defaultIncoterm,
      ...(input.addresses !== undefined && { addresses: this.normalizeAddresses(input.addresses) }) };
  }

  async createCompanyInTransaction(input: UpsertCompanyRequest, client: Prisma.TransactionClient): Promise<CompanyWorkspace> {
    const workspace = this.buildCompanyWorkspace(randomUUID(), this.normalizeCompanyCreateInput(input));
    await this.persistCompany(workspace, client);
    return workspace;
  }

  /** Detached candidate is published only after the caller's transaction commits. */
  publishCommittedCompany(workspace?: CompanyWorkspace): void {
    if (!this.prismaService.connectionEnabled && workspace && !this.companies.some(({ company }) => company.id === workspace.company.id))
      this.companies.unshift(workspace);
  }

  async updateCompany(
    companyId: string,
    input: UpdateCompanyRequest,
    actor: AuthUser,
  ): Promise<CompanyWorkspace> {
    // Serialize this shared partial boundary through commit and cache publication.
    const queueKey = this.tenantContext.getTenantId() + ':' + companyId;
    const previous = this.updateCompanyQueues.get(queueKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => gate);
    this.updateCompanyQueues.set(queueKey, tail);
    await previous;
    try {
      return await this.updateCompanyLocked(companyId, input, actor);
    } finally {
      release();
      if (this.updateCompanyQueues.get(queueKey) === tail) this.updateCompanyQueues.delete(queueKey);
    }
  }

  private async updateCompanyLocked(
    companyId: string,
    input: UpdateCompanyRequest,
    actor: AuthUser,
  ): Promise<CompanyWorkspace> {
    await this.ensureCache();
    const existing = this.companies.find(entry => entry.company.id === companyId);
    if (!existing || !CompaniesService.isVisibleTo(existing.company, actor)) {
      throw noIdempotencyEffect(new NotFoundException('Company not found'));
    }

    const patch = this.normalizeCompanyPatch(input);
    if (
      patch.managerUserId !== undefined &&
      !isCompanyVisibleTo({ managerUserId: patch.managerUserId }, actor)
    ) {
      throw noIdempotencyEffect(new ForbiddenException('Only your own assignment is available'));
    }
    const candidate: CompanyWorkspace = {
      ...existing,
      company: { ...existing.company, ...patch },
    };
    // A blank supplied name may mirror the other resulting name, as on full edit.
    const legal = candidate.company.legalName.trim();
    const display = candidate.company.displayName.trim();
    if (!legal && !display) {
      throw noIdempotencyEffect(new BadRequestException('At least one of legalName or displayName is required'));
    }
    candidate.company.legalName = legal || display;
    candidate.company.displayName = display || legal;
    const rolesChanged = candidate.company.roles.length !== existing.company.roles.length
      || candidate.company.roles.some(role => !existing.company.roles.includes(role));
    const lostCustomerRole = existing.company.roles.includes('customer')
      && !candidate.company.roles.includes('customer');

    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      await this.prismaService.$transaction(async tx => {
        if (patch.managerUserId !== undefined)
          await this.setCompanyManager(candidate.company, patch.managerUserId, tx);
        const updated = await tx.crmCompany.updateMany({
          where: { id: companyId, tenantId, ...companyVisibilityWhere(actor) },
          data: {
            ...this.companyPersistenceData(candidate),
            ...(patch.managerUserId !== undefined && { managerUserId: candidate.company.managerUserId }),
          },
        });
        if (updated.count !== 1) throw new NotFoundException('Company not found');
        if (rolesChanged) {
          await tx.crmCompanyRole.deleteMany({ where: { companyId } });
          await tx.crmCompanyRole.createMany({
            data: candidate.company.roles.map(roleType => ({ companyId, roleType })),
          });
        }
        if (lostCustomerRole) {
          await tx.portalUserTenant.updateMany({
            where: { companyId, tenantId, status: { in: ['active', 'invited'] } },
            data: { status: 'suspended' },
          });
        }
      });
    }

    if (!this.prismaService.connectionEnabled && patch.managerUserId !== undefined) {
      await this.setCompanyManager(candidate.company, patch.managerUserId, this.prismaService);
    }
    // The detached candidate becomes visible only after every required write commits.
    this.companies = this.companies.map(entry =>
      entry.company.id === companyId ? candidate : entry);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'company.updated',
      entityType: 'company',
      entityId: candidate.company.id,
      entityLabel: candidate.company.displayName,
      detail: {
        roles: candidate.company.roles,
        isActive: candidate.company.isActive,
        portalAccessRevoked: lostCustomerRole,
      },
    });
    return candidate;
  }

  private normalizeCompanyPatch(input: UpdateCompanyRequest): UpdateCompanyRequest {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw noIdempotencyEffect(new BadRequestException('Company patch must be an object'));
    }
    const patch: UpdateCompanyRequest = {};
    const stringFields = ['legalName', 'displayName', 'countryCode', 'taxId',
      'manager', 'city', 'notes'] as const;
    for (const field of stringFields) {
      if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
      if (typeof input[field] !== 'string') {
        throw noIdempotencyEffect(new BadRequestException(field + ' must be a string'));
      }
      patch[field] = input[field].trim();
    }
    if (patch.countryCode !== undefined) patch.countryCode = patch.countryCode.toUpperCase();
    if (input.addresses !== undefined) patch.addresses = this.normalizeAddresses(input.addresses);
    if (input.managerUserId !== undefined) patch.managerUserId = input.managerUserId;
    if (Object.prototype.hasOwnProperty.call(input, 'isActive')) {
      if (typeof input.isActive !== 'boolean') {
        throw noIdempotencyEffect(new BadRequestException('isActive must be a boolean'));
      }
      patch.isActive = input.isActive;
    }
    if (Object.prototype.hasOwnProperty.call(input, 'roles')) {
      if (!Array.isArray(input.roles) || input.roles.some(role => typeof role !== 'string')) {
        throw noIdempotencyEffect(new BadRequestException('roles must be an array of strings'));
      }
      patch.roles = this.normalizeRoles(input.roles);
    }
    const nullableStrings = ['creditLimitCurrency', 'defaultPaymentTerms', 'defaultIncoterm'] as const;
    for (const field of nullableStrings) {
      if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
      const value = input[field];
      if (value !== null && typeof value !== 'string') {
        throw noIdempotencyEffect(new BadRequestException(field + ' must be a string or null'));
      }
      patch[field] = value === null ? null : value.trim();
    }
    if (Object.prototype.hasOwnProperty.call(input, 'creditLimit')) {
      const value = input.creditLimit;
      if (value !== null && (
        (typeof value !== 'string' && typeof value !== 'number')
        || (typeof value === 'string' && !value.trim())
        || !Number.isFinite(Number(value)) || Number(value) < 0
      )) {
        throw noIdempotencyEffect(new BadRequestException('Credit limit must be a finite non-negative number'));
      }
      patch.creditLimit = typeof value === 'string' ? value.trim() : value;
    }
    if (!Object.keys(patch).length) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'COMPANY_UPDATE_EMPTY',
        message: 'At least one supported company field is required',
      }));
    }
    return patch;
  }
  async deleteCompany(companyId: string, actor: AuthUser): Promise<{ ok: true }> {
    const company = await this.getCompanyWorkspace(companyId);
    const tenantId = this.tenantContext.getTenantId();

    if (this.prismaService.connectionEnabled) {
      const counts = await Promise.all([
        this.prismaService.salesRfq.count({ where: { requesterCompanyId: companyId, tenantId } }),
        this.prismaService.salesOrder.count({ where: { companyId, tenantId } }),
        this.prismaService.task.count({ where: { companyId, tenantId } }),
        this.prismaService.claim.count({ where: { clientCompanyId: companyId, tenantId } }),
        // FEAT-143 step B / D6: a contract in any status (voided included)
        // still blocks deletion — the foreign key (onDelete: Restrict) is only
        // the backstop for this explicit, better-worded refusal.
        this.prismaService.crmContract.count({ where: { companyId, tenantId } }),
      ]);
      const total = counts.reduce((sum, c) => sum + c, 0);
      if (total > 0) {
        throw new BadRequestException(
          `Нельзя удалить — есть ${total} связанных записей (RFQ, КП, заказы, задачи, претензии, договоры). Деактивируйте компанию вместо удаления.`,
        );
      }

      await this.prismaService.crmCompany.deleteMany({ where: { id: companyId, tenantId } });
    }

    const idx = this.companies.findIndex((e) => e.company.id === companyId);
    if (idx !== -1) this.companies.splice(idx, 1);

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'company.deleted',
      entityType: 'company',
      entityId: companyId,
      entityLabel: company.company.displayName,
    });

    return { ok: true };
  }

  async createContact(
    companyId: string,
    input: UpsertCompanyContactRequest,
    actor: AuthUser,
  ): Promise<{ contact: CompanyContact }> {
    const company = await this.getCompanyWorkspace(companyId);
    this.assertWorkspaceVisible(company, actor);
    const contact = this.buildContact(companyId, randomUUID(), input);

    await this.persistContact(company, contact, true);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'company_contact.created',
      entityType: 'company_contact',
      entityId: contact.id,
      entityLabel: contact.fullName,
      detail: { companyId, companyName: company.company.displayName },
    });

    return { contact };
  }

  async updateContact(
    companyId: string,
    contactId: string,
    input: UpsertCompanyContactRequest,
    actor: AuthUser,
  ): Promise<{ contact: CompanyContact }> {
    const company = await this.getCompanyWorkspace(companyId);
    this.assertWorkspaceVisible(company, actor);
    const contact = company.contacts.find((entry) => entry.id === contactId);

    if (!contact) {
      throw new NotFoundException('Contact not found');
    }

    const updated = this.buildContact(companyId, contactId, input);

    await this.persistContact(company, updated, false);
    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'company_contact.updated',
      entityType: 'company_contact',
      entityId: contact.id,
      entityLabel: updated.fullName,
      detail: { companyId, companyName: company.company.displayName },
    });

    return { contact: updated };
  }

  async seedIfNeeded(force = false): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const existingCount = await this.prismaService.crmCompany.count({
      where: { tenantId },
    });

    if (!force && process.env.DATABASE_BASELINE_SEED !== 'force' && (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')) {
      return;
    }

    const seedIds = DEFAULT_COMPANIES.map((entry) => entry.company.id);
    const existingSeedRows = await this.prismaService.crmCompany.findMany({
      where: { id: { in: seedIds } },
      select: { id: true, tenantId: true },
    });
    const foreignSeedRows = existingSeedRows.filter(
      (row) => row.tenantId !== tenantId,
    );
    if (foreignSeedRows.length > 0) {
      const conflicts = foreignSeedRows
        .map((row) => `${row.id} (${row.tenantId})`)
        .join(', ');
      throw new Error(
        `Baseline company seed refused: fixed seed IDs are owned by another tenant: ${conflicts}`,
      );
    }

    for (const entry of DEFAULT_COMPANIES) {
      await this.prismaService.crmCompany.upsert({
        where: { id: entry.company.id },
        update: {
          legalName: entry.company.legalName,
          displayName: entry.company.displayName,
          countryCode: entry.company.countryCode,
          taxId: entry.company.taxId,
          managerName: entry.company.manager,
          city: entry.company.city,
          notes: entry.company.notes,
          bankAccountsJson: entry.company.bankAccounts as Prisma.InputJsonValue,
          addressesJson: entry.company.addresses as Prisma.InputJsonValue,
          salesContextJson: entry.salesContext as Prisma.InputJsonValue,
          procurementContextJson:
            entry.procurementContext as Prisma.InputJsonValue,
          balancesJson: entry.balances as Prisma.InputJsonValue,
          isActive: entry.company.isActive,
        },
        create: {
          id: entry.company.id,
          tenantId,
          legalName: entry.company.legalName,
          displayName: entry.company.displayName,
          countryCode: entry.company.countryCode,
          taxId: entry.company.taxId,
          managerName: entry.company.manager,
          city: entry.company.city,
          notes: entry.company.notes,
          bankAccountsJson: entry.company.bankAccounts as Prisma.InputJsonValue,
          addressesJson: entry.company.addresses as Prisma.InputJsonValue,
          salesContextJson: entry.salesContext as Prisma.InputJsonValue,
          procurementContextJson:
            entry.procurementContext as Prisma.InputJsonValue,
          balancesJson: entry.balances as Prisma.InputJsonValue,
          isActive: entry.company.isActive,
          roles: {
            create: entry.company.roles.map((roleType) => ({ roleType })),
          },
          contacts: {
            create: entry.contacts.map((contact) => ({
              id: contact.id,
              fullName: contact.fullName,
              email: contact.email,
              phone: contact.phone,
              positionTitle: contact.positionTitle,
              isPrimary: contact.isPrimary,
            })),
          },
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_COMPANIES.map((e) => e.company.id);
    await this.prismaService.crmCompany.deleteMany({ where: { id: { in: ids } } });
    this.companies = await this.loadFromPrisma();
  }

  async reloadFromPrisma(): Promise<void> {
    this.companies = await this.loadFromPrisma();
  }

  private async loadFromPrisma(): Promise<CompanyWorkspace[]> {
    const companies = await this.prismaService.crmCompany.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      include: {
        roles: true,
        contacts: {
          orderBy: [{ isPrimary: 'desc' }, { fullName: 'asc' }],
        },
      },
      orderBy: { displayName: 'asc' },
    });

    return companies.map((company) => ({
      company: {
        id: company.id,
        legalName: company.legalName,
        displayName: company.displayName,
        countryCode: company.countryCode ?? '',
        taxId: company.taxId ?? '',
        isActive: company.isActive,
        roles: company.roles.map((role) => role.roleType),
        manager: company.managerName ?? '',
        managerUserId: company.managerUserId ?? null,
        city: company.city ?? '',
        notes: company.notes ?? '',
        creditLimit: company.creditLimit?.toString() ?? null,
        creditLimitCurrency: company.creditLimitCurrency ?? null,
        defaultPaymentTerms: company.defaultPaymentTerms ?? null,
        defaultIncoterm: company.defaultIncoterm ?? null,
        communicationLanguage: company.communicationLanguage ?? undefined,
        bankAccounts:
          (company.bankAccountsJson as
            | CompanyWorkspace['company']['bankAccounts']
            | null) ?? [],
        addresses:
          (company.addressesJson as
            | CompanyWorkspace['company']['addresses']
            | null) ?? [],
      },
      contacts: company.contacts.map((contact) => ({
        id: contact.id,
        companyId: contact.companyId,
        fullName: contact.fullName,
        email: contact.email ?? '',
        phone: contact.phone ?? '',
        positionTitle: contact.positionTitle ?? '',
        isPrimary: contact.isPrimary,
      })),
      salesContext: (company.salesContextJson as
        | CompanyWorkspace['salesContext']
        | null) ?? {
        activeRfqs: 0,
        openQuotations: 0,
        openSalesOrders: 0,
      },
      procurementContext: (company.procurementContextJson as
        | CompanyWorkspace['procurementContext']
        | null) ?? {
        supplierOffersPending: 0,
        activePurchaseOrders: 0,
      },
      balances: (company.balancesJson as
        | CompanyWorkspace['balances']
        | null) ?? {
        receivables: '0',
        payables: '0',
      },
    }));
  }

  private buildCompanyWorkspace(
    companyId: string,
    input: UpsertCompanyRequest,
  ): CompanyWorkspace {
    const legalName = (input.legalName ?? '').trim();
    const displayName = (input.displayName ?? '').trim();

    if (!displayName) {
      throw new BadRequestException('Display name is required');
    }

    return {
      company: {
        id: companyId,
        legalName,
        displayName,
        countryCode: (input.countryCode ?? '').trim().toUpperCase(),
        taxId: (input.taxId ?? '').trim(),
        isActive: input.isActive,
        roles: this.normalizeRoles(input.roles),
        manager: (input.manager ?? '').trim(),
        managerUserId: null,
        city: (input.city ?? '').trim(),
        notes: input.notes?.trim() ?? '',
        creditLimit: input.creditLimit ?? null,
        creditLimitCurrency: input.creditLimitCurrency ?? null,
        defaultPaymentTerms: input.defaultPaymentTerms ?? null,
        defaultIncoterm: input.defaultIncoterm ?? null,
        bankAccounts: [],
        addresses: input.addresses ?? [],
      },
      contacts: [],
      salesContext: {
        activeRfqs: 0,
        openQuotations: 0,
        openSalesOrders: 0,
      },
      procurementContext: {
        supplierOffersPending: 0,
        activePurchaseOrders: 0,
      },
      balances: {
        receivables: '0',
        payables: '0',
      },
    };
  }

  private normalizeAddresses(value: unknown): CompanyWorkspace['company']['addresses'] {
    const reject = (field: string, detail: string) => noIdempotencyEffect(new BadRequestException({
      code: 'COMPANY_ADDRESSES_INVALID', field, message: field + ' ' + detail,
    }));
    if (!Array.isArray(value)) throw reject('addresses', 'must be an array.');
    const required = ['addressType', 'line1', 'city', 'countryCode'] as const;
    const optional = ['line2', 'postalCode'] as const;
    const allowed = new Set<string>([...required, ...optional]);
    return value.map((address, index) => {
      const path = `addresses[${index}]`;
      if (!address || typeof address !== 'object' || Array.isArray(address)) throw reject(path, 'must be an address object.');
      for (const field of Object.keys(address)) {
        if (!allowed.has(field)) throw reject(path + '.' + field, 'is unsupported.');
      }
      for (const field of required) {
        if (typeof address[field] !== 'string' || !address[field].trim())
          throw reject(path + '.' + field, 'must be a nonempty string.');
      }
      for (const field of optional) {
        if (address[field] !== undefined && typeof address[field] !== 'string')
          throw reject(path + '.' + field, 'must be a string.');
      }
      return {
        addressType: address.addressType.trim(), line1: address.line1.trim(),
        city: address.city.trim(), countryCode: address.countryCode.trim().toUpperCase(),
        ...(address.line2 !== undefined && { line2: address.line2.trim() }),
        ...(address.postalCode !== undefined && { postalCode: address.postalCode.trim() }),
      };
    });
  }

  private normalizeRoles(roles: string[]): string[] {
    const normalizedRoles = Array.from(
      new Set(roles.map((role) => role.trim().toLowerCase()).filter(Boolean)),
    );

    if (normalizedRoles.length === 0) {
      throw new BadRequestException('At least one company role is required');
    }

    return normalizedRoles;
  }

  private companyPersistenceData(company: CompanyWorkspace) {
    return {
      legalName: company.company.legalName,
      displayName: company.company.displayName,
      countryCode: company.company.countryCode,
      taxId: company.company.taxId,
      managerName: company.company.manager,
      city: company.company.city,
      notes: company.company.notes,
      bankAccountsJson: company.company.bankAccounts as Prisma.InputJsonValue,
      addressesJson: company.company.addresses as Prisma.InputJsonValue,
      salesContextJson: company.salesContext as Prisma.InputJsonValue,
      procurementContextJson:
        company.procurementContext as Prisma.InputJsonValue,
      balancesJson: company.balances as Prisma.InputJsonValue,
      isActive: company.company.isActive,
      creditLimit: company.company.creditLimit != null ? company.company.creditLimit : null,
      creditLimitCurrency: company.company.creditLimitCurrency ?? null,
      defaultPaymentTerms: company.company.defaultPaymentTerms ?? null,
      defaultIncoterm: company.company.defaultIncoterm ?? null,
      locallyModified: true,
    };
  }

  private async persistCompany(company: CompanyWorkspace, client: Prisma.TransactionClient | PrismaService = this.prismaService): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    await client.crmCompany.upsert({
      where: { id: company.company.id },
      update: this.companyPersistenceData(company),
      create: {
        id: company.company.id,
        tenantId: this.tenantContext.getTenantId(),
        managerUserId: company.company.managerUserId,
        legalName: company.company.legalName,
        displayName: company.company.displayName,
        countryCode: company.company.countryCode,
        taxId: company.company.taxId,
        managerName: company.company.manager,
        city: company.company.city,
        notes: company.company.notes,
        bankAccountsJson: company.company.bankAccounts as Prisma.InputJsonValue,
        addressesJson: company.company.addresses as Prisma.InputJsonValue,
        salesContextJson: company.salesContext as Prisma.InputJsonValue,
        procurementContextJson:
          company.procurementContext as Prisma.InputJsonValue,
        balancesJson: company.balances as Prisma.InputJsonValue,
        isActive: company.company.isActive,
        creditLimit: company.company.creditLimit != null ? company.company.creditLimit : null,
        creditLimitCurrency: company.company.creditLimitCurrency ?? null,
        defaultPaymentTerms: company.company.defaultPaymentTerms ?? null,
        defaultIncoterm: company.company.defaultIncoterm ?? null,
      },
    });

    await client.crmCompanyRole.deleteMany({
      where: { companyId: company.company.id },
    });

    await client.crmCompanyRole.createMany({
      data: company.company.roles.map((roleType) => ({
        companyId: company.company.id,
        roleType,
      })),
    });
  }

  private buildContact(
    companyId: string,
    contactId: string,
    input: UpsertCompanyContactRequest,
  ): CompanyContact {
    // Guard against undefined fields — surface as 400, not 500.
    if (typeof input?.fullName !== 'string' || !input.fullName.trim()) {
      throw new BadRequestException('Contact full name is required');
    }

    return {
      id: contactId,
      companyId,
      fullName: input.fullName.trim(),
      email: (input.email ?? '').trim(),
      phone: (input.phone ?? '').trim(),
      positionTitle: (input.positionTitle ?? '').trim(),
      isPrimary: input.isPrimary ?? false,
    };
  }

  async listActivities(companyId: string, actor?: AuthUser) {
    if (!this.prismaService.connectionEnabled) return { items: [] };
    if (actor) await this.getCompanyWorkspace(companyId, actor);
    const tenantId = this.tenantContext.getTenantId();
    const items = await this.prismaService.crmActivity.findMany({
      where: { companyId, tenantId },
      orderBy: { date: 'desc' },
      take: 50,
      include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true }, orderBy: { uploadedAt: 'desc' } } },
    });
    return { items: items.map(a => ({ id: a.id, date: a.date.toISOString(), type: a.type, title: a.title, body: a.body, createdBy: a.createdBy, attachments: a.attachments })) };
  }

  async createActivity(companyId: string, input: { date: string; type: string; title: string; body?: string }, actor: AuthUser) {
    if (!this.prismaService.connectionEnabled) throw new Error('DB not available');
    await this.getCompanyWorkspace(companyId, actor);
    const item = await this.prismaService.crmActivity.create({
      data: { companyId, tenantId: this.tenantContext.getTenantId(), date: new Date(input.date), type: input.type, title: input.title.trim(), body: input.body?.trim() || null, createdBy: actor.displayName || actor.login },
    });
    return { id: item.id };
  }

  async updateActivity(companyId: string, activityId: string, input: { date?: string; type?: string; title?: string; body?: string }, actor: AuthUser) {
    if (!this.prismaService.connectionEnabled) throw new BadRequestException('DB not available');
    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prismaService.crmActivity.findFirst({ where: { id: activityId, companyId, tenantId } });
    if (!existing) throw new NotFoundException('Activity not found');
    if (existing.createdBy !== (actor.displayName || actor.login) && !actor.roles?.includes('system_admin')) {
      throw new BadRequestException('Only the author can edit this activity');
    }
    const data = {
      ...(input.date !== undefined && { date: new Date(input.date) }),
      ...(input.type !== undefined && { type: input.type }),
      ...(input.title !== undefined && { title: input.title.trim() }),
      ...(input.body !== undefined && { body: input.body?.trim() || null }),
    };
    const written = await this.prismaService.crmActivity.updateMany({
      where: { id: activityId, tenantId, title: existing.title, body: existing.body, createdBy: existing.createdBy },
      data,
    });
    if (written.count !== 1) throw new BadRequestException('Activity changed; reload before editing');
    const merged = { ...existing, ...data };
    return { id: merged.id, date: (merged.date instanceof Date ? merged.date : new Date(merged.date as string)).toISOString(), type: merged.type, title: merged.title, body: merged.body, createdBy: merged.createdBy };
  }

  async deleteActivity(companyId: string, activityId: string, actor: AuthUser) {
    if (!this.prismaService.connectionEnabled) throw new BadRequestException('DB not available');
    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prismaService.crmActivity.findFirst({ where: { id: activityId, companyId, tenantId } });
    if (!existing) throw new NotFoundException('Activity not found');
    if (existing.createdBy !== (actor.displayName || actor.login) && !actor.roles?.includes('system_admin')) {
      throw new BadRequestException('Only the author can delete this activity');
    }
    await this.prismaService.crmActivity.deleteMany({ where: { id: activityId, tenantId } });
    return { ok: true };
  }

  async listChannels(companyId: string) {
    if (!this.prismaService.connectionEnabled) return { items: [] };
    const tenantId = this.tenantContext.getTenantId();
    const items = await this.prismaService.crmCompanyChannel.findMany({
      where: { companyId, tenantId },
      orderBy: { createdAt: 'asc' },
    });
    return {
      items: items.map((c) => ({
        id: c.id,
        platform: c.platform,
        externalId: c.externalId,
        label: c.label,
        capabilities: c.capabilities,
        isActive: c.isActive,
      })),
    };
  }

  private static readonly VALID_PLATFORMS = new Set(['telegram', 'whatsapp', 'max', 'email']);
  private static readonly VALID_CAPABILITIES = new Set([
    'order_status', 'rfq_reply', 'rfq_incoming', 'payment_due', 'general',
  ]);

  private assertValidPlatform(platform: string): void {
    if (!CompaniesService.VALID_PLATFORMS.has(platform)) {
      throw new BadRequestException(`Invalid platform "${platform}". Allowed: ${[...CompaniesService.VALID_PLATFORMS].join(', ')}`);
    }
  }

  private assertValidCapabilities(capabilities: string[]): void {
    const invalid = capabilities.filter((c) => !CompaniesService.VALID_CAPABILITIES.has(c));
    if (invalid.length > 0) {
      throw new BadRequestException(`Invalid capabilities: ${invalid.join(', ')}`);
    }
  }

  async createChannel(companyId: string, input: { platform: string; externalId: string; label?: string; capabilities?: string[] }) {
    if (!this.prismaService.connectionEnabled) throw new Error('DB not available');
    if (!input.platform || !input.externalId?.trim()) throw new BadRequestException('platform and externalId are required');
    this.assertValidPlatform(input.platform);
    if (input.capabilities) this.assertValidCapabilities(input.capabilities);
    const item = await this.prismaService.crmCompanyChannel.create({
      data: {
        companyId,
        tenantId: this.tenantContext.getTenantId(),
        platform: input.platform,
        externalId: input.externalId.trim(),
        label: input.label?.trim() || null,
        capabilities: input.capabilities ?? [],
      },
    });
    return { id: item.id };
  }

  async updateChannel(companyId: string, channelId: string, input: { platform?: string; externalId?: string; label?: string; capabilities?: string[]; isActive?: boolean }) {
    if (!this.prismaService.connectionEnabled) throw new Error('DB not available');
    const tenantId = this.tenantContext.getTenantId();
    await this.prismaService.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM crm_company_channels WHERE id = ${channelId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
    const existing = await tx.crmCompanyChannel.findFirst({ where: { id: channelId, companyId, tenantId } });
    if (!existing) throw new NotFoundException('Channel not found');
    const erased = await tx.piiAnonymizationLog.findMany({ where: { tenantId, entityTable: 'crm_company_channels', entityId: channelId }, select: { fieldsErased: true } });
    const fields = new Set(erased.flatMap(row => row.fieldsErased));
    if ((fields.has('externalId') && (input.externalId !== undefined || input.platform !== undefined || input.isActive === true)) || (fields.has('label') && input.label !== undefined && (input.label?.trim() || null) !== existing.label)) throw new BadRequestException('Erased channel fields cannot be restored');
    if (input.platform !== undefined) this.assertValidPlatform(input.platform);
    if (input.capabilities !== undefined) this.assertValidCapabilities(input.capabilities);
    await tx.crmCompanyChannel.updateMany({
      where: { id: channelId, tenantId },
      data: {
        ...(input.platform !== undefined && { platform: input.platform }),
        ...(input.externalId !== undefined && { externalId: input.externalId.trim() }),
        ...(input.label !== undefined && { label: input.label?.trim() || null }),
        ...(input.capabilities !== undefined && { capabilities: input.capabilities }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
      },
    });
    });
    return { ok: true };
  }

  async deleteChannel(companyId: string, channelId: string) {
    if (!this.prismaService.connectionEnabled) throw new Error('DB not available');
    const tenantId = this.tenantContext.getTenantId();
    const existing = await this.prismaService.crmCompanyChannel.findFirst({ where: { id: channelId, companyId, tenantId } });
    if (!existing) throw new NotFoundException('Channel not found');
    await this.prismaService.crmCompanyChannel.deleteMany({ where: { id: channelId, tenantId } });
    return { ok: true };
  }

  private async persistContact(company: CompanyWorkspace, contact: CompanyContact, creating: boolean): Promise<void> {
    if (this.prismaService.connectionEnabled) {
      const tenantId = this.tenantContext.getTenantId();
      await this.prismaService.$transaction(async tx => {
        await lockCompanyContacts(tx, tenantId, company.company.id);
        const parent = await tx.crmCompany.findFirst({ where: { id: company.company.id, tenantId }, select: { id: true } });
        if (!parent) throw new NotFoundException('Company not found');
        const data = { fullName: contact.fullName, email: contact.email || null, phone: contact.phone || null,
          positionTitle: contact.positionTitle || null, isPrimary: contact.isPrimary };
        if (!creating) {
          const current = await tx.crmContact.findFirst({ where: { id: contact.id, companyId: parent.id } });
          if (!current) throw new NotFoundException('Contact not found');
          const erased = await tx.piiAnonymizationLog.findMany({ where: { tenantId, entityTable: 'crm_contacts', entityId: contact.id }, select: { fieldsErased: true } });
          const protectedFields = new Set(erased.flatMap(row => row.fieldsErased));
          for (const field of ['fullName', 'email', 'phone', 'positionTitle'] as const) {
            if (protectedFields.has(field) && data[field] !== current[field]) {
              throw new ConflictException('Erased contact fields cannot be restored. Reload the contact.');
            }
          }
        }
        if (contact.isPrimary) await tx.crmContact.updateMany({ where: { companyId: parent.id, isPrimary: true }, data: { isPrimary: false } });
        if (creating) await tx.crmContact.create({ data: { id: contact.id, companyId: parent.id, ...data } });
        else await tx.crmContact.update({ where: { id: contact.id }, data });
      });
      // Ordinary reads already reload; do not publish a stale full workspace.
      return;
    }
    if (contact.isPrimary) company.contacts.forEach(entry => { entry.isPrimary = entry.id === contact.id; });
    if (creating) company.contacts.unshift(contact);
    else {
      const current = company.contacts.find(entry => entry.id === contact.id);
      if (current) Object.assign(current, contact);
    }
  }

  // ── Price history ─────────────────────────────────────────────────────────

  async getCompanyPriceHistory(companyId: string) {
    if (!this.prismaService.connectionEnabled) return { items: [] };
    const tenantId = this.tenantContext.getTenantId();
    const orders = await this.prismaService.salesOrder.findMany({
      where: { companyId, tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { orderNo: true, currencyCode: true, createdAt: true, linesJson: true, origin: true, status: true, sourceIssuedAt: true, sourceReference: true },
    });

    interface LineItem { productName?: string; productId?: string; requestedText?: string; unitPrice?: string; quantity?: number; uom?: string }

    const items: Array<{
      orderNo: string;
      productName: string;
      unitPrice: string;
      currency: string;
      quantity: number;
      uom: string;
      date: string;
      origin: string;
      sourceReference: string | null;
    }> = [];

    for (const order of orders) {
      const lines = (order.linesJson as LineItem[] | null) ?? [];
      for (const line of lines) {
        if (line.unitPrice) {
          items.push({
            orderNo: order.orderNo,
            productName: line.productName ?? line.requestedText ?? '—',
            unitPrice: line.unitPrice,
            currency: order.currencyCode,
            quantity: line.quantity ?? 0,
            uom: line.uom ?? 'pcs',
            date: isHistoricalSalesOrder(order) ? order.sourceIssuedAt?.toISOString() ?? '' : order.createdAt.toISOString(),
            origin: order.origin,
            sourceReference: order.sourceReference,
          });
        }
      }
    }

    return { items };
  }

  // ── Activity attachments ─────────────────────────────────────────────────

  private get uploadsDir(): string {
    return process.env.UPLOADS_DIR ?? path.resolve(process.cwd(), 'uploads');
  }

  private async assertActivityVisible(companyId: string, activityId: string, actor: AuthUser): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new NotFoundException('Activity not found');
    const activity = await this.prismaService.crmActivity.findFirst({
      where: { id: activityId, companyId, tenantId, company: { tenantId } },
      select: { company: { select: { managerUserId: true } } },
    });
    if (!activity || !CompaniesService.isVisibleTo(activity.company, actor)) {
      throw new NotFoundException('Activity not found');
    }
  }

  async listActivityAttachments(companyId: string, activityId: string, actor: AuthUser) {
    if (!this.prismaService.connectionEnabled) return { items: [] };
    await this.assertActivityVisible(companyId, activityId, actor);
    const items = await this.prismaService.crmActivityAttachment.findMany({
      where: { activityId, piiErasureOperationId: null },
      orderBy: { uploadedAt: 'desc' },
      select: { id: true, fileName: true, fileSize: true, mimeType: true, uploadedBy: true, uploadedAt: true },
    });
    return { items };
  }

  async uploadActivityAttachment(
    companyId: string,
    activityId: string,
    file: Express.Multer.File,
    actor: AuthUser,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    await this.assertActivityVisible(companyId, activityId, actor);

    assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
    await assertUploadBytesSafe(file, 10 * 1024 * 1024);
    const fileId = randomUUID();
    return this.prismaService.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM crm_activities WHERE id = ${activityId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
    const parent = await tx.crmActivity.findFirst({ where: { id: activityId, companyId, tenantId } });
    if (!parent) throw new NotFoundException('Activity not found');
    await tx.$executeRaw`SELECT pii_assert_activity_files_idle(${activityId}::uuid)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
    const dir = path.join(this.uploadsDir, 'activities', tenantId, activityId);
    fs.mkdirSync(dir, { recursive: true });
    const storagePath = path.join(dir, `${fileId}-${file.originalname}`);
    fs.writeFileSync(storagePath, file.buffer, { flag: 'wx' });

    try {
    const attachment = await tx.crmActivityAttachment.create({
      data: {
        id: fileId,
        activityId,
        fileName: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype,
        storagePath,
        uploadedBy: actor.displayName || actor.login,
      },
      select: { id: true, fileName: true, fileSize: true, mimeType: true, uploadedBy: true, uploadedAt: true },
    });

    return attachment;
    } catch (error) {
      // This call exclusively created this UUID path. Never clean up a pre-existing file.
      try { fs.unlinkSync(storagePath); } catch { /* retain original metadata error */ }
      throw error;
    }
    });
  }

  async downloadActivityAttachment(companyId: string, activityId: string, fileId: string, actor: AuthUser): Promise<{ stream: Readable; fileName: string; mimeType: string }> {
    await this.assertActivityVisible(companyId, activityId, actor);
    const attachment = await this.prismaService.crmActivityAttachment.findFirst({
      where: { id: fileId, activityId },
    });
    if (!attachment) throw new NotFoundException('Attachment not found');
    if (attachment.piiErasureOperationId) throw new NotFoundException('Attachment unavailable');
    if (!fs.existsSync(attachment.storagePath)) throw new NotFoundException('File missing from storage');
    return {
      stream: fs.createReadStream(attachment.storagePath),
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
    };
  }

  async deleteActivityAttachment(companyId: string, activityId: string, fileId: string, actor: AuthUser) {
    await this.assertActivityVisible(companyId, activityId, actor);
    return this.prismaService.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM crm_activities WHERE id = ${activityId}::uuid AND "tenantId" = ${actor.tenantId} FOR UPDATE`;
    const attachment = await tx.crmActivityAttachment.findFirst({
      where: { id: fileId, activityId },
    });
    if (!attachment) throw new NotFoundException('Attachment not found');
    if (attachment.piiErasureOperationId) throw new BadRequestException('Attachment erasure pending');

    // Delete file from disk
    try { fs.unlinkSync(attachment.storagePath); } catch { /* file may already be gone */ }

    await tx.crmActivityAttachment.deleteMany({ where: { id: fileId, activityId } });
    });
  }
}
