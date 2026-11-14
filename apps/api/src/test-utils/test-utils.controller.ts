import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Post,
  Query,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { TestUtilsService } from './test-utils.service';
import { SkipTenantGuard } from '../common/tenant.guard';

/**
 * Test-only endpoints for E2E test setup and teardown.
 *
 * Safety locks (BOTH must pass before any destructive action):
 *   1. TEST_CLEANUP_SECRET env var must be set AND match the x-test-secret header.
 *   2. The target tenant must have isTestTenant = true (real tenants always have false).
 *
 * This module is conditionally registered in app.module.ts only when
 * TEST_CLEANUP_SECRET is set, so the routes are entirely absent from the
 * production route table.
 */
@SkipThrottle()
@SkipTenantGuard()
@Controller('test')
export class TestUtilsController {
  constructor(private readonly service: TestUtilsService) {}

  private checkSecret(header: string | undefined): void {
    const secret = process.env.TEST_CLEANUP_SECRET;
    // If no secret is configured, these endpoints are disabled entirely.
    if (!secret || !header || header !== secret) {
      throw new ForbiddenException(
        'Test utilities are not enabled or the secret is invalid',
      );
    }
  }

  private checkU5FixtureAccess(header: string | undefined): void {
    this.checkSecret(header);
    if (
      process.env.NODE_ENV !== 'test' ||
      process.env.PLAYWRIGHT_E2E !== 'true' ||
      process.env.U5_DB_FIXTURES !== 'true'
    ) {
      throw new ForbiddenException(
        'U5 DB fixtures are only available to the explicit Playwright test harness',
      );
    }
  }

  private checkU15FixtureAccess(header: string | undefined): void {
    this.checkSecret(header);
    if (
      process.env.NODE_ENV !== 'test' ||
      process.env.PLAYWRIGHT_E2E !== 'true' ||
      process.env.U15_DB_FIXTURES !== 'true'
    ) {
      throw new ForbiddenException(
        'U15 DB fixtures are only available to the explicit Playwright test harness',
      );
    }
  }

  private checkU18FixtureAccess(header: string | undefined): void {
    this.checkSecret(header);
    if (
      process.env.NODE_ENV !== 'test' ||
      process.env.PLAYWRIGHT_E2E !== 'true' ||
      process.env.U18_DB_FIXTURES !== 'true'
    ) {
      throw new ForbiddenException(
        'U18 DB fixtures are only available to the explicit Playwright test harness',
      );
    }
  }

  private checkU11FixtureAccess(header: string | undefined): void {
    this.checkSecret(header);
    if (
      process.env.NODE_ENV !== 'test' ||
      process.env.PLAYWRIGHT_E2E !== 'true' ||
      process.env.U11_DB_FIXTURES !== 'true'
    ) {
      throw new ForbiddenException(
        'U11 DB fixtures are only available to the explicit Playwright test harness',
      );
    }
  }

  /** Create the isolated PostgreSQL-backed fixture graph for U5 browser tests. */
  @Post('u5-rfq-intake/setup')
  async setupU5RfqIntake(@Headers('x-test-secret') secret: string | undefined) {
    this.checkU5FixtureAccess(secret);
    return this.service.setupU5RfqIntake();
  }

  /** Create the isolated PostgreSQL-backed fixture graph for U15 browser tests. */
  @Post('u15-commercial/setup')
  async setupU15Commercial(
    @Headers('x-test-secret') secret: string | undefined,
  ) {
    this.checkU15FixtureAccess(secret);
    return this.service.setupU15Commercial();
  }

  /** Create the isolated VAT-only PostgreSQL graph without sending email. */
  @Post('feat-141-vat/setup')
  async setupQuotationVat(@Headers('x-test-secret') secret: string | undefined) {
    this.checkU15FixtureAccess(secret);
    return this.service.setupQuotationVat();
  }

  /** Read persisted VAT fixtures and remaining resources without updating them. */
  @Post('feat-141-vat/inspect')
  async inspectQuotationVat(
    @Headers('x-test-secret') secret: string | undefined,
    @Body() body: { tenantId: string },
  ) {
    this.checkU15FixtureAccess(secret);
    return this.service.inspectQuotationVat(body.tenantId);
  }

  /** Create the isolated PostgreSQL-backed reference customer portal graph. */
  @Post('u11-reference-portal/setup')
  async setupU11ReferencePortal(
    @Headers('x-test-secret') secret: string | undefined,
  ) {
    this.checkU11FixtureAccess(secret);
    return this.service.setupU11ReferencePortal();
  }

  /** Create the isolated finance graph used by the U18 management-picture browser contract. */
  @Post('u18-management-picture/setup')
  async setupU18ManagementPicture(
    @Headers('x-test-secret') secret: string | undefined,
  ) {
    this.checkU18FixtureAccess(secret);
    return this.service.setupU18ManagementPicture();
  }

  /** Create a fresh isolated test tenant + admin user. */
  @Post('setup')
  async setup(@Headers('x-test-secret') secret: string | undefined) {
    this.checkSecret(secret);
    return this.service.setup();
  }

  /** Delete all data belonging to a test tenant (isTestTenant = true only). */
  @Post('teardown')
  async teardown(
    @Headers('x-test-secret') secret: string | undefined,
    @Body() body: { tenantId: string },
  ) {
    this.checkSecret(secret);
    await this.service.teardown(body.tenantId);
    return { ok: true };
  }

  /** Reload in-memory service caches from the DB (called after direct Prisma test inserts). */
  @Post('reload-caches')
  async reloadCaches(@Headers('x-test-secret') secret: string | undefined) {
    this.checkSecret(secret);
    await this.service.reloadCaches();
    return { ok: true };
  }

  /** Create a minimal RFQ in the DB for a test tenant (bypasses the intake thread flow). */
  @Post('create-rfq')
  async createRfq(
    @Headers('x-test-secret') secret: string | undefined,
    @Body()
    body: {
      tenantId: string;
      companyId: string;
      companyName: string;
      productText: string;
    },
  ) {
    this.checkSecret(secret);
    return this.service.createTestRfq(
      body.tenantId,
      body.companyId,
      body.companyName,
      body.productText,
    );
  }

  /** Create a shipment in the DB (no API endpoint for shipment creation exists). */
  @Post('create-shipment')
  async createShipment(
    @Headers('x-test-secret') secret: string | undefined,
    @Body()
    body: { tenantId: string; salesOrderNo: string; purchaseOrderNo: string },
  ) {
    this.checkSecret(secret);
    return this.service.createTestShipment(
      body.tenantId,
      body.salesOrderNo,
      body.purchaseOrderNo,
    );
  }

  /** Create a full procurement chain (inquiry → offer → PO) in the DB. */
  @Post('create-procurement')
  async createProcurement(
    @Headers('x-test-secret') secret: string | undefined,
    @Body()
    body: { tenantId: string; salesOrderNo: string; supplierName: string },
  ) {
    this.checkSecret(secret);
    return this.service.createTestProcurement(
      body.tenantId,
      body.salesOrderNo,
      body.supplierName,
    );
  }

  /** Create one staff user per non-admin role with direct passwords (no invite flow). */
  @Post('setup-users')
  async setupUsers(
    @Headers('x-test-secret') secret: string | undefined,
    @Body() body: { tenantId: string },
  ) {
    this.checkSecret(secret);
    return this.service.setupTestUsers(body.tenantId);
  }

  /**
   * Login bypassing the rate limiter (the entire controller is @SkipThrottle).
   * Used in E2E tests that need to log in 8+ users in quick succession.
   */
  @Post('login')
  async login(
    @Headers('x-test-secret') secret: string | undefined,
    @Body() body: { login: string; password: string },
  ) {
    this.checkSecret(secret);
    return this.service.login(body.login, body.password);
  }

  /** Return a pending portal invite token (for bypassing email in E2E tests). */
  @Get('portal-invite-token')
  async portalInviteToken(
    @Headers('x-test-secret') secret: string | undefined,
    @Query('tenantId') tenantId: string,
    @Query('email') email: string,
  ) {
    this.checkSecret(secret);
    return this.service.getPortalInviteToken(tenantId, email);
  }
}
