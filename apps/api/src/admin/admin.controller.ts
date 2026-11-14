import { randomUUID, randomBytes } from 'node:crypto';
import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query, UseGuards, HttpCode } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminStatsService } from './admin-stats.service';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminSearchService, SEARCH_TYPES, type SearchType } from './admin-search.service';
import { PlatformSettingsService, SETTING_ALERT_BOT_TOKEN, SETTING_ALERT_CHAT_ID } from './platform-settings.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { InternalAuthGuard } from '../internal-auth/internal-auth.guard';
import { CurrentInternalUser } from '../internal-auth/current-internal-user.decorator';
import { SkipTenantGuard } from '../common/tenant.guard';
import type { InternalStaffUser } from '../internal-auth/internal-auth.types';
import { PrismaService } from '../database/prisma.service';
import { hashPassword, cloneDefaultAuthRoles, resolvePermissions } from '../auth/auth.seed';
import { TenantsService } from '../tenants/tenants.service';
import { assertNewPassword } from '../auth/password-policy';

const INVITE_TTL_HOURS = 72;

/** Convert BigInt fields to Number so JSON.stringify doesn't throw. */
function sanitizeTenant<T extends Record<string, unknown>>(t: T): T {
  return {
    ...t,
    storageQuotaBytes: Number(t.storageQuotaBytes ?? 0),
    storageUsedBytes: Number(t.storageUsedBytes ?? 0),
  };
}

@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly adminStatsService: AdminStatsService,
    private readonly adminDashboardService: AdminDashboardService,
    private readonly adminSearchService: AdminSearchService,
    private readonly platformSettings: PlatformSettingsService,
    private readonly prismaService: PrismaService,
    private readonly tenantsService: TenantsService,
  ) {}

  // Internal-staff-only: platform health overview. Uses the internal token,
  // completely separate from customer auth.
  @Get('health')
  @UseGuards(InternalAuthGuard)
  async getHealth() {
    return this.adminStatsService.getHealth();
  }

  // FEAT-091 — internal Dashboard "triage" payload (single aggregator instead
  // of 5 parallel calls from the server component).
  @Get('dashboard/triage')
  @UseGuards(InternalAuthGuard)
  async getDashboardTriage() {
    return this.adminDashboardService.getTriage();
  }

  // Re-runs the system check (bypasses any caches) — wired up to the
  // "Retry checks" button on the degraded SystemBar.
  @Post('dashboard/retry-checks')
  @HttpCode(200)
  @UseGuards(InternalAuthGuard)
  async retryDashboardChecks() {
    return this.adminDashboardService.retryChecks();
  }

  // FEAT-095 — multi-entity search for the internal ⌘K command palette.
  // Returns up to 5 hits per entity group. Min 2 chars; below that → 400.
  @Get('search')
  @UseGuards(InternalAuthGuard)
  async searchInternal(
    @Query('q') q?: string,
    @Query('types') types?: string,
  ) {
    const query = (q ?? '').trim();
    if (query.length < 2) {
      throw new BadRequestException('Query must be at least 2 characters');
    }
    const requestedTypes = (types ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t): t is SearchType => (SEARCH_TYPES as readonly string[]).includes(t));
    return this.adminSearchService.search(query, requestedTypes);
  }

  // Internal-staff-only: list all tenants
  @Get('tenants')
  @UseGuards(InternalAuthGuard)
  async getTenants() {
    const tenants = await this.prismaService.tenant.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        country: true,
        defaultLocale: true,
        defaultCurrency: true,
        plan: true,
        status: true,
        onboardingCompleted: true,
        trialEndsAt: true,
        frozenAt: true,
        createdAt: true,
      },
    });
    return { items: tenants };
  }

  // Internal-staff-only: get single tenant with extended info
  @Get('tenants/:id')
  @UseGuards(InternalAuthGuard)
  async getTenant(@Param('id') id: string) {
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');

    const [userCount, portalUserCount, pendingInvites, lastLoginUser, smtpCount] = await Promise.all([
      this.prismaService.authUser.count({ where: { tenantId: id } }),
      this.prismaService.portalUserTenant.count({ where: { tenantId: id } }),
      this.prismaService.authUser.count({ where: { tenantId: id, inviteToken: { not: null } } }),
      this.prismaService.authUser.findFirst({
        where: { tenantId: id, lastLoginAt: { not: null } },
        orderBy: { lastLoginAt: 'desc' },
        select: { lastLoginAt: true, displayName: true },
      }),
      this.prismaService.smtpImapConnection.count({ where: { tenantId: id, isActive: true } }),
    ]);

    return {
      item: {
        ...sanitizeTenant(tenant),
        userCount,
        portalUserCount,
        pendingInvites,
        lastLoginAt: lastLoginUser?.lastLoginAt ?? null,
        lastLoginUser: lastLoginUser?.displayName ?? null,
        emailConfigured: smtpCount > 0,
      },
    };
  }

  // Internal-staff-only: update tenant status / trial / plan / region (super_admin only)
  @Patch('tenants/:id/status')
  @UseGuards(InternalAuthGuard)
  async updateTenantStatus(
    @Param('id') id: string,
    @Body() body: {
      status?: string;
      plan?: string;
      trialEndsAt?: string;
      name?: string;
      country?: string;
      defaultLocale?: string;
      defaultCurrency?: string;
    },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can change tenant status');
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');

    const VALID_STATUSES = ['trial_active', 'active', 'trial_expired', 'suspended'];
    const VALID_PLANS = ['trial', 'starter', 'growth', 'enterprise'];
    const VALID_LOCALES = ['ru', 'en', 'he'];

    const data: Record<string, unknown> = {};
    if (body.status !== undefined) {
      if (!VALID_STATUSES.includes(body.status)) throw new BadRequestException(`Invalid status. Allowed: ${VALID_STATUSES.join(', ')}`);
      data.status = body.status;
    }
    if (body.plan !== undefined) {
      if (!VALID_PLANS.includes(body.plan)) throw new BadRequestException(`Invalid plan. Allowed: ${VALID_PLANS.join(', ')}`);
      data.plan = body.plan;
    }
    if (body.trialEndsAt !== undefined) {
      data.trialEndsAt = new Date(body.trialEndsAt);
    }
    if (body.name !== undefined && body.name.trim()) {
      data.name = body.name.trim();
    }
    if (body.country !== undefined) {
      const country = body.country.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(country)) throw new BadRequestException('country must be a 2-letter ISO code');
      data.country = country;
    }
    if (body.defaultLocale !== undefined) {
      if (!VALID_LOCALES.includes(body.defaultLocale)) throw new BadRequestException(`Invalid defaultLocale. Allowed: ${VALID_LOCALES.join(', ')}`);
      data.defaultLocale = body.defaultLocale;
    }
    if (body.defaultCurrency !== undefined) {
      const code = body.defaultCurrency.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(code)) throw new BadRequestException('defaultCurrency must be a 3-letter ISO code');
      data.defaultCurrency = code;
    }

    // BUG-127: the tenant update and its lifecycle-log entries must commit
    // together. Writing the log after a separate update means a failed log
    // insert leaves a state change with no audit trail. Run both in one
    // interactive transaction so it's all-or-nothing.
    const updated = await this.prismaService.$transaction(async (tx) => {
      const t = await tx.tenant.update({ where: { id }, data });

      // Lifecycle log for traceability — country migration is high-impact
      // (VAT defaults, currency provider, legal forms) so we record the
      // before/after values in metadata.
      if (data.country && data.country !== tenant.country) {
        await tx.tenantLifecycleLog.create({
          data: {
            tenantId: id,
            tenantName: tenant.name,
            event: 'plan_changed',
            actorId: actor.id,
            actorType: 'staff',
            actorEmail: actor.login,
            metadata: {
              change: 'country',
              from: tenant.country,
              to: data.country,
              reason: 'super_admin migration via /admin/tenants/:id/status',
            },
          },
        });
      }

      // Record status / trial-date changes too (previously only country
      // migrations were logged), so every subscription-state change is auditable.
      if (
        (data.status !== undefined && data.status !== tenant.status) ||
        data.trialEndsAt !== undefined
      ) {
        await tx.tenantLifecycleLog.create({
          data: {
            tenantId: id,
            tenantName: tenant.name,
            event: 'status_changed',
            actorId: actor.id,
            actorType: 'super_admin',
            actorEmail: actor.login,
            metadata: {
              fromStatus: tenant.status,
              toStatus: (data.status as string | undefined) ?? tenant.status,
              previousTrialEndsAt: tenant.trialEndsAt
                ? tenant.trialEndsAt.toISOString()
                : null,
              newTrialEndsAt:
                data.trialEndsAt instanceof Date
                  ? data.trialEndsAt.toISOString()
                  : undefined,
            },
          },
        });
      }

      return t;
    });

    return { item: sanitizeTenant(updated) };
  }

  // Internal-staff-only: dedicated atomic trial extension (super_admin only).
  // BUG-127: the generic /status form lets a super_admin edit `trialEndsAt` and
  // `status` independently. Extending the date but leaving status at
  // `trial_expired` kept the tenant blocked by TenantGuard (which keys ONLY on
  // status), so the only working workaround was a manual SQL UPDATE. This sets
  // both together — a future end date AND status=trial_active — and logs it.
  @Patch('tenants/:id/extend-trial')
  @UseGuards(InternalAuthGuard)
  async extendTenantTrial(
    @Param('id') id: string,
    @Body() body: { trialEndsAt?: string },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can extend a tenant trial');
    }
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');

    if (!body.trialEndsAt) throw new BadRequestException('trialEndsAt is required');
    const newEnd = new Date(body.trialEndsAt);
    if (Number.isNaN(newEnd.getTime())) {
      throw new BadRequestException('trialEndsAt must be a valid date');
    }
    // Must move the deadline into the future, otherwise the tenant re-blocks
    // on the very next request.
    if (newEnd.getTime() <= Date.now()) {
      throw new BadRequestException('trialEndsAt must be in the future');
    }

    // Reactivation and its audit log must be atomic — a committed status flip
    // with a failed log insert would reactivate the trial with no audit trail.
    const updated = await this.prismaService.$transaction(async (tx) => {
      const t = await tx.tenant.update({
        where: { id },
        data: { status: 'trial_active', trialEndsAt: newEnd },
      });

      await tx.tenantLifecycleLog.create({
        data: {
          tenantId: id,
          tenantName: tenant.name,
          event: 'trial_extended',
          actorId: actor.id,
          actorType: 'super_admin',
          actorEmail: actor.login,
          metadata: {
            fromStatus: tenant.status,
            toStatus: 'trial_active',
            previousTrialEndsAt: tenant.trialEndsAt
              ? tenant.trialEndsAt.toISOString()
              : null,
            newTrialEndsAt: newEnd.toISOString(),
          },
        },
      });

      return t;
    });

    return { item: sanitizeTenant(updated) };
  }

  // Internal-staff-only: update tenant storage quota (super_admin only)
  @Patch('tenants/:id/quota')
  @UseGuards(InternalAuthGuard)
  async updateTenantQuota(
    @Param('id') id: string,
    @Body() body: { quotaBytes: number },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can change tenant quota');
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');

    if (typeof body.quotaBytes !== 'number' || body.quotaBytes < 0) {
      throw new BadRequestException('quotaBytes must be a non-negative number');
    }

    const updated = await this.prismaService.tenant.update({
      where: { id },
      data: { storageQuotaBytes: BigInt(body.quotaBytes) },
    });
    return {
      item: {
        id: updated.id,
        name: updated.name,
        storageQuotaBytes: Number(updated.storageQuotaBytes),
        storageUsedBytes: Number(updated.storageUsedBytes),
      },
    };
  }

  // Internal-staff-only: freeze tenant (super_admin only)
  @Post('tenants/:id/freeze')
  @UseGuards(InternalAuthGuard)
  async freezeTenant(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can freeze tenants');
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    if (tenant.frozenAt) throw new BadRequestException('Tenant is already frozen');

    const now = new Date();
    const updated = await this.prismaService.tenant.update({
      where: { id },
      data: { frozenAt: now, frozenById: actor.id },
    });

    await this.prismaService.tenantLifecycleLog.create({
      data: {
        tenantId: id,
        tenantName: tenant.name,
        event: 'frozen',
        actorId: actor.id,
        actorType: 'super_admin',
        actorEmail: actor.login,
        metadata: { reason: 'manual_freeze' },
      },
    });

    return { item: sanitizeTenant(updated) };
  }

  // Internal-staff-only: reactivate frozen tenant (super_admin only)
  @Post('tenants/:id/reactivate')
  @UseGuards(InternalAuthGuard)
  async reactivateTenant(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can reactivate tenants');
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');
    if (!tenant.frozenAt) throw new BadRequestException('Tenant is not frozen');

    const updated = await this.prismaService.tenant.update({
      where: { id },
      data: { frozenAt: null, frozenById: null },
    });

    await this.prismaService.tenantLifecycleLog.create({
      data: {
        tenantId: id,
        tenantName: tenant.name,
        event: 'reactivated',
        actorId: actor.id,
        actorType: 'super_admin',
        actorEmail: actor.login,
        metadata: { previouslyFrozenAt: tenant.frozenAt?.toISOString() },
      },
    });

    return { item: sanitizeTenant(updated) };
  }

  // Internal-staff-only: get lifecycle log for a tenant
  @Get('tenants/:id/lifecycle-log')
  @UseGuards(InternalAuthGuard)
  async getTenantLifecycleLog(@Param('id') id: string) {
    const logs = await this.prismaService.tenantLifecycleLog.findMany({
      where: { tenantId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { items: logs };
  }

  // Internal-staff-only: delete tenant (super_admin only)
  @Delete('tenants/:id')
  @UseGuards(InternalAuthGuard)
  @HttpCode(200)
  async deleteTenant(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can delete tenants');
    const tenant = await this.prismaService.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Tenant not found');

    // Log the deletion before cascade
    await this.prismaService.tenantLifecycleLog.create({
      data: {
        tenantId: id,
        tenantName: tenant.name,
        event: 'deleted_permanent',
        actorId: actor.id,
        actorType: 'super_admin',
        actorEmail: actor.login,
        metadata: { isTestTenant: tenant.isTestTenant, plan: tenant.plan, status: tenant.status },
      },
    });

    // Full cascade: delete ALL tenant-scoped records, then the tenant itself.
    // Models without tenantId (e.g. CrmContact, SalesRfqLine) are cascade-deleted
    // by the DB when their parent (CrmCompany, SalesRfq) is deleted.
    // Order: children with FK deps first, then parents, then tenant.
    const w = { where: { tenantId: id } } as const;
    await this.prismaService.$transaction([
      // --- SupportTicketRead has no tenantId and no FK cascade — clean via subquery ---
      this.prismaService.$executeRaw`DELETE FROM support_ticket_reads WHERE "ticketId" IN (SELECT id FROM support_tickets WHERE "tenantId" = ${id})`,

      // --- Tables with tenantId: children-first order ---
      // Children of PricingContour (BrandTierDiscount has tenantId; PricingTier cascades from contour)
      this.prismaService.brandTierDiscount.deleteMany(w),
      // WikiDocument has tenantId (also cascades from WikiCollection)
      this.prismaService.wikiDocument.deleteMany(w),
      // CrmCompanyChannel has tenantId (also cascades from CrmCompany)
      this.prismaService.crmCompanyChannel.deleteMany(w),
      // CrmActivity has tenantId (also cascades from CrmCompany; CrmActivityAttachment cascades from CrmActivity)
      this.prismaService.crmActivity.deleteMany(w),

      // --- Main tenant-scoped tables (alphabetical within tiers) ---
      // Auth
      this.prismaService.authUser.deleteMany(w),
      this.prismaService.authRole.deleteMany(w),
      this.prismaService.authAuditEvent.deleteMany(w),
      // CRM (CrmContact, CrmCompanyRole, CatalogProductIdentifier, CatalogSupplierProductLink cascade from CrmCompany)
      this.prismaService.crmCompany.deleteMany(w),
      // Catalog (CatalogProductIdentifier, CatalogSupplierProductLink also cascade from CatalogProduct)
      this.prismaService.catalogProduct.deleteMany(w),
      // Sales (SalesIntakeMessage cascades from thread; SalesRfqLine cascades from rfq)
      this.prismaService.salesIntakeThread.deleteMany(w),
      this.prismaService.salesRfq.deleteMany(w),
      this.prismaService.salesQuotation.deleteMany(w),
      this.prismaService.salesOrder.deleteMany(w),
      // Procurement
      this.prismaService.procSupplierInquiry.deleteMany(w),
      this.prismaService.procSupplierOffer.deleteMany(w),
      this.prismaService.procPurchaseOrder.deleteMany(w),
      // Logistics
      this.prismaService.logShipment.deleteMany(w),
      this.prismaService.logInventoryMovement.deleteMany(w),
      // Finance
      this.prismaService.finBalanceEntry.deleteMany(w),
      this.prismaService.landedCostEntry.deleteMany(w),
      this.prismaService.exchangeRate.deleteMany(w),
      this.prismaService.vatRule.deleteMany(w),
      this.prismaService.fiscalDocument.deleteMany(w),
      // Pricing (PricingTier cascades from PricingContour; BrandTierDiscount deleted above)
      this.prismaService.pricingContour.deleteMany(w),
      this.prismaService.pricingRule.deleteMany(w),
      this.prismaService.pricingRuleChangeLog.deleteMany(w),
      this.prismaService.supplierMarginFloor.deleteMany(w),
      this.prismaService.contractPrice.deleteMany(w),
      this.prismaService.priceCalculationLog.deleteMany(w),
      this.prismaService.priceListImport.deleteMany(w),
      this.prismaService.supplierPriceListProfile.deleteMany(w),
      // Documents
      this.prismaService.docLinkedDocument.deleteMany(w),
      this.prismaService.docDocumentTemplate.deleteMany(w),
      this.prismaService.docGeneratedDocument.deleteMany(w),
      // Notifications / Alerts
      this.prismaService.sysAlert.deleteMany(w),
      this.prismaService.notificationRule.deleteMany(w),
      this.prismaService.notificationLog.deleteMany(w),
      // Email / Messenger
      this.prismaService.communicationPolicy.deleteMany(w),
      this.prismaService.emailConnection.deleteMany(w),
      this.prismaService.smtpImapConnection.deleteMany(w),
      this.prismaService.emailSentLog.deleteMany(w),
      this.prismaService.messengerConnection.deleteMany(w),
      this.prismaService.messengerUserLink.deleteMany(w),
      // Integrations
      this.prismaService.integrationConfig.deleteMany(w),
      this.prismaService.externalSyncLog.deleteMany(w),
      // Trials / Claims (TrialItem cascades from TrialCase; ClaimItem cascades from Claim)
      this.prismaService.trialCase.deleteMany(w),
      this.prismaService.claim.deleteMany(w),
      // Support (SupportTicketMessage cascades from SupportTicket; SupportTicketRead deleted above via raw SQL)
      this.prismaService.supportTicket.deleteMany(w),
      // Tasks / Handoffs
      this.prismaService.task.deleteMany(w),
      this.prismaService.handoff.deleteMany(w),
      this.prismaService.returnRequest.deleteMany(w),
      // Settings / System
      this.prismaService.systemSettings.deleteMany(w),
      // AI
      this.prismaService.aiInteractionLog.deleteMany(w),
      // Wiki (WikiDocument deleted above)
      this.prismaService.wikiCollection.deleteMany(w),
      // Attachments
      this.prismaService.attachment.deleteMany(w),
      // GDPR / Compliance
      this.prismaService.legalAcceptance.deleteMany(w),
      this.prismaService.dataSubjectRequest.deleteMany(w),
      this.prismaService.securityIncident.deleteMany(w),
      this.prismaService.dataErasureJob.deleteMany(w),
      this.prismaService.piiAnonymizationLog.deleteMany(w),
      this.prismaService.retentionPolicy.deleteMany(w),
      // Portal
      this.prismaService.portalUserTenant.deleteMany(w),
      // TenantApplication has optional tenantId — unlink, don't delete (keeps registration history)
      this.prismaService.tenantApplication.updateMany({ where: { tenantId: id }, data: { tenantId: null } }),
      // Finally delete the tenant itself
      this.prismaService.tenant.delete({ where: { id } }),
    ]);
    return { ok: true };
  }

  // Internal-staff-only: list all internal staff members
  @Get('staff')
  @UseGuards(InternalAuthGuard)
  async getStaff() {
    const rows = await this.prismaService.internalStaff.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        login: true,
        displayName: true,
        role: true,
        isActive: true,
        passwordHash: true,
        lastLoginAt: true,
        createdAt: true,
      },
    });
    const items = rows.map(({ passwordHash, ...rest }) => ({
      ...rest,
      pendingInvite: passwordHash === null,
    }));
    return { items };
  }

  // ── Invite flow ──────────────────────────────────────────────────────────────

  // Internal-staff-only: create invite link (super_admin only)
  @Post('staff/invite')
  @UseGuards(InternalAuthGuard)
  async inviteStaff(
    @Body() body: { login: string; displayName: string; role?: string },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can invite staff');
    }
    const login = (body.login ?? '').trim().toLowerCase();
    const displayName = (body.displayName ?? '').trim();
    const role = body.role === 'super_admin' ? 'super_admin' : 'staff';

    if (!login) throw new BadRequestException('login is required');
    if (!displayName) throw new BadRequestException('displayName is required');

    const existing = await this.prismaService.internalStaff.findUnique({ where: { login } });
    if (existing) throw new BadRequestException('Login already in use');

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);

    await this.prismaService.internalStaff.create({
      data: {
        id: randomUUID(),
        login,
        displayName,
        role,
        isActive: false,
        passwordHash: null,
        inviteToken: token,
        inviteExpiresAt: expiresAt,
      },
    });

    const baseUrl = process.env.INTERNAL_BASE_URL ?? process.env.APP_URL ?? 'http://localhost:3001';
    const inviteLink = `${baseUrl}/internal/invite/${token}`;
    return { ok: true, inviteLink, emailSent: false };
  }

  // PUBLIC: validate invite token and return basic info (no auth)
  @Get('staff/invite/:token')
  @SkipTenantGuard()
  async getInviteInfo(@Param('token') token: string) {
    const staff = await this.prismaService.internalStaff.findUnique({
      where: { inviteToken: token },
      select: { login: true, displayName: true, inviteExpiresAt: true, passwordHash: true },
    });
    if (!staff || !staff.inviteExpiresAt || staff.inviteExpiresAt < new Date()) {
      throw new NotFoundException('Invite link is invalid or has expired');
    }
    if (staff.passwordHash !== null) {
      throw new BadRequestException('This invite has already been used');
    }
    return { login: staff.login, displayName: staff.displayName };
  }

  // PUBLIC: accept invite — set password and activate (no auth)
  @Post('staff/invite/:token/accept')
  @SkipTenantGuard()
  async acceptInvite(
    @Param('token') token: string,
    @Body() body: { password: string },
  ) {
    const staff = await this.prismaService.internalStaff.findUnique({
      where: { inviteToken: token },
      select: { id: true, inviteExpiresAt: true, passwordHash: true },
    });
    if (!staff || !staff.inviteExpiresAt || staff.inviteExpiresAt < new Date()) {
      throw new NotFoundException('Invite link is invalid or has expired');
    }
    if (staff.passwordHash !== null) {
      throw new BadRequestException('This invite has already been used');
    }
    const password = body.password ?? '';
    assertNewPassword(password);

    await this.prismaService.internalStaff.update({
      where: { id: staff.id },
      data: {
        passwordHash: hashPassword(password),
        isActive: true,
        inviteToken: null,
        inviteExpiresAt: null,
      },
    });
    return { ok: true };
  }

  // Internal-staff-only: resend invite for a pending account (super_admin only)
  @Post('staff/:id/resend-invite')
  @UseGuards(InternalAuthGuard)
  async resendInvite(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can resend invites');
    }
    const staff = await this.prismaService.internalStaff.findUnique({ where: { id } });
    if (!staff) throw new NotFoundException('Staff member not found');
    if (staff.passwordHash !== null) {
      throw new BadRequestException('Account is already active — use reset-password instead');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);
    await this.prismaService.internalStaff.update({
      where: { id },
      data: { inviteToken: token, inviteExpiresAt: expiresAt },
    });
    const baseUrl = process.env.INTERNAL_BASE_URL ?? process.env.APP_URL ?? 'http://localhost:3001';
    const inviteLink = `${baseUrl}/internal/invite/${token}`;
    return { ok: true, inviteLink, emailSent: false };
  }

  // Internal-staff-only: send password reset link to an active account (super_admin only)
  @Post('staff/:id/reset-password')
  @UseGuards(InternalAuthGuard)
  async resetPassword(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can reset passwords');
    }
    const staff = await this.prismaService.internalStaff.findUnique({ where: { id } });
    if (!staff) throw new NotFoundException('Staff member not found');
    if (staff.passwordHash === null) {
      throw new BadRequestException('Account has not been activated yet — use resend-invite instead');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 60 * 60 * 1000);
    await this.prismaService.internalStaff.update({
      where: { id },
      data: { inviteToken: token, inviteExpiresAt: expiresAt },
    });
    const baseUrl = process.env.INTERNAL_BASE_URL ?? process.env.APP_URL ?? 'http://localhost:3001';
    const resetLink = `${baseUrl}/internal/invite/${token}`;
    return { ok: true, resetLink, emailSent: false };
  }

  // Internal-staff-only: toggle active/suspended
  @Patch('staff/:id/status')
  @UseGuards(InternalAuthGuard)
  async toggleStaffStatus(
    @Param('id') id: string,
    @Body() body: { isActive: boolean },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can change staff status');
    }
    if (actor.id === id) throw new BadRequestException('Cannot deactivate yourself');
    // Protect against deactivating the last active super_admin.
    if (body.isActive === false) {
      const target = await this.prismaService.internalStaff.findUnique({
        where: { id },
        select: { role: true, isActive: true },
      });
      if (target?.role === 'super_admin' && target.isActive) {
        const active = await this.prismaService.internalStaff.count({
          where: { role: 'super_admin', isActive: true },
        });
        if (active <= 1) {
          throw new BadRequestException('Cannot deactivate the last active super_admin');
        }
      }
    }
    const staff = await this.prismaService.internalStaff.update({
      where: { id },
      data: { isActive: body.isActive },
      select: { id: true, login: true, displayName: true, role: true, isActive: true, lastLoginAt: true, createdAt: true },
    });
    return { item: staff };
  }

  /** Update staff role (super_admin ↔ staff). Protects last super_admin. */
  @Patch('staff/:id/role')
  @UseGuards(InternalAuthGuard)
  async updateStaffRole(
    @Param('id') id: string,
    @Body() body: { role: 'super_admin' | 'staff' },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can change staff role');
    }
    if (!['super_admin', 'staff'].includes(body.role)) {
      throw new BadRequestException('Invalid role');
    }
    if (actor.id === id && body.role !== 'super_admin') {
      throw new BadRequestException('Cannot demote yourself');
    }
    // Protect against removing the last super_admin (active).
    if (body.role === 'staff') {
      const target = await this.prismaService.internalStaff.findUnique({
        where: { id },
        select: { role: true, isActive: true },
      });
      if (target?.role === 'super_admin' && target.isActive) {
        const active = await this.prismaService.internalStaff.count({
          where: { role: 'super_admin', isActive: true },
        });
        if (active <= 1) {
          throw new BadRequestException('Cannot demote the last active super_admin');
        }
      }
    }
    const staff = await this.prismaService.internalStaff.update({
      where: { id },
      data: { role: body.role },
      select: { id: true, login: true, displayName: true, role: true, isActive: true, lastLoginAt: true, createdAt: true },
    });
    return { item: staff };
  }

  /** Update staff login (email) and/or displayName. */
  @Patch('staff/:id')
  @UseGuards(InternalAuthGuard)
  async updateStaffProfile(
    @Param('id') id: string,
    @Body() body: { login?: string; displayName?: string },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can edit staff');
    }
    const data: Record<string, string> = {};
    if (body.login !== undefined) {
      const normalized = body.login.trim().toLowerCase();
      if (!normalized || !normalized.includes('@')) {
        throw new BadRequestException('Login must be a valid email');
      }
      // Enforce global login uniqueness among staff
      const existing = await this.prismaService.internalStaff.findFirst({
        where: { login: normalized, NOT: { id } },
        select: { id: true },
      });
      if (existing) throw new BadRequestException('Login already taken');
      data.login = normalized;
    }
    if (body.displayName !== undefined) {
      const trimmed = body.displayName.trim();
      if (!trimmed) throw new BadRequestException('Display name cannot be empty');
      data.displayName = trimmed;
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException('No fields to update');
    }
    const staff = await this.prismaService.internalStaff.update({
      where: { id },
      data,
      select: { id: true, login: true, displayName: true, role: true, isActive: true, lastLoginAt: true, createdAt: true },
    });
    return { item: staff };
  }

  /** Hard-delete a staff member. Requires confirm=email to protect. */
  @Delete('staff/:id')
  @UseGuards(InternalAuthGuard)
  @HttpCode(200)
  async deleteStaff(
    @Param('id') id: string,
    @Body() body: { confirmLogin?: string },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') {
      throw new BadRequestException('Only super_admin can delete staff');
    }
    if (actor.id === id) throw new BadRequestException('Cannot delete yourself');

    const target = await this.prismaService.internalStaff.findUnique({
      where: { id },
      select: { id: true, login: true, role: true, isActive: true },
    });
    if (!target) throw new NotFoundException('Staff not found');

    // Confirm by typing the target's login — prevents accidental deletes.
    if (!body.confirmLogin || body.confirmLogin.trim().toLowerCase() !== target.login.toLowerCase()) {
      throw new BadRequestException('confirmLogin must match the target login');
    }

    // Protect last super_admin (active).
    if (target.role === 'super_admin' && target.isActive) {
      const active = await this.prismaService.internalStaff.count({
        where: { role: 'super_admin', isActive: true },
      });
      if (active <= 1) {
        throw new BadRequestException('Cannot delete the last active super_admin');
      }
    }

    await this.prismaService.internalStaff.delete({ where: { id } });
    return { ok: true };
  }

  // ── Alert settings (InternalAuthGuard only) ─────────────────────────────
  // Bot token is WRITE-ONLY — GET never returns the actual token value.

  @Get('platform-settings/alerts')
  @UseGuards(InternalAuthGuard)
  async getAlertSettings() {
    return this.platformSettings.getAlertSettingsSafe();
  }

  @Post('platform-settings/alerts')
  @UseGuards(InternalAuthGuard)
  async saveAlertSettings(
    @Body() body: { botToken?: string; chatId?: string },
    @CurrentInternalUser() staff: InternalStaffUser,
  ) {
    if (body.botToken !== undefined && body.botToken.trim()) {
      await this.platformSettings.set(SETTING_ALERT_BOT_TOKEN, body.botToken.trim(), staff.login);
    }
    if (body.chatId !== undefined) {
      await this.platformSettings.set(SETTING_ALERT_CHAT_ID, body.chatId.trim(), staff.login);
    }
    return this.platformSettings.getAlertSettingsSafe();
  }

  @Post('platform-settings/alerts/test')
  @UseGuards(InternalAuthGuard)
  async testAlertBot() {
    return this.platformSettings.sendTestAlert();
  }

  @Post('platform-settings/alerts/detect-chat')
  @UseGuards(InternalAuthGuard)
  async detectAlertChat() {
    return this.platformSettings.detectChatId();
  }

  // ── Tenant Applications ─────────────────────────────────────────────────

  // Internal-staff-only: list all tenant applications (optional status filter)
  @Get('applications')
  @UseGuards(InternalAuthGuard)
  async getApplications(@Query('status') status?: string) {
    const where: Record<string, unknown> = {};
    if (status && ['pending', 'approved', 'rejected'].includes(status)) {
      where.status = status;
    }
    const items = await this.prismaService.tenantApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
    return { items };
  }

  // Internal-staff-only: approve a tenant application (super_admin only)
  @Post('applications/:id/approve')
  @UseGuards(InternalAuthGuard)
  async approveApplication(
    @Param('id') id: string,
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can approve applications');

    const app = await this.prismaService.tenantApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('Application not found');
    if (app.status !== 'pending') throw new BadRequestException(`Application is already ${app.status}`);

    // Derive a slug from the company name
    const baseSlug = app.companyName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 30) || 'company';
    // Ensure slug is at least 3 chars
    const slug = baseSlug.length < 3 ? baseSlug + '-co' : baseSlug;

    // Determine default currency from country
    const currencyMap: Record<string, string> = { IL: 'ILS', US: 'USD', GB: 'GBP', EU: 'EUR' };
    const defaultCurrency = currencyMap[app.country] ?? 'USD';

    // Create tenant
    const tenant = await this.tenantsService.createTenant({
      name: app.companyName,
      slug,
      country: app.country,
      defaultLocale: app.locale,
      defaultCurrency,
    });

    // Create admin user for the new tenant
    const normalizedEmail = app.email.trim().toLowerCase();
    const adminRoles = ['system_admin'];
    const roleCatalog = cloneDefaultAuthRoles();
    const adminPermissions = resolvePermissions(adminRoles, roleCatalog);
    const tempPassword = randomBytes(16).toString('hex');

    await this.prismaService.authUser.create({
      data: {
        id: randomUUID(),
        tenantId: tenant.id,
        login: normalizedEmail,
        email: normalizedEmail,
        displayName: app.companyName,
        passwordHash: hashPassword(tempPassword),
        rolesJson: adminRoles,
        permissionsJson: adminPermissions,
        isActive: true,
      },
    });

    // Update application status
    await this.prismaService.tenantApplication.update({
      where: { id },
      data: {
        status: 'approved',
        reviewedBy: actor.login,
        reviewedAt: new Date(),
        tenantId: tenant.id,
      },
    });

    return { ok: true, tenantId: tenant.id, tempPassword };
  }

  // Internal-staff-only: reject a tenant application (super_admin only)
  @Post('applications/:id/reject')
  @UseGuards(InternalAuthGuard)
  async rejectApplication(
    @Param('id') id: string,
    @Body() body: { reason?: string },
    @CurrentInternalUser() actor: InternalStaffUser,
  ) {
    if (actor.role !== 'super_admin') throw new BadRequestException('Only super_admin can reject applications');

    const app = await this.prismaService.tenantApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('Application not found');
    if (app.status !== 'pending') throw new BadRequestException(`Application is already ${app.status}`);

    await this.prismaService.tenantApplication.update({
      where: { id },
      data: {
        status: 'rejected',
        reviewedBy: actor.login,
        reviewedAt: new Date(),
        rejectReason: (body.reason ?? '').trim() || null,
      },
    });

    return { ok: true };
  }

  @Get('seed/status')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async getDemoStatus() {
    return this.adminService.getDemoStatus();
  }

  @Post('seed')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async loadDemoData() {
    return this.adminService.loadDemoData();
  }

  @Delete('seed')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async clearDemoData() {
    return this.adminService.clearDemoData();
  }
}
