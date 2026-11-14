import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import { PermissionsGuard } from '../../auth/permissions.guard';
import { RequirePermissions } from '../../auth/permissions.decorator';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { AuthUser } from '../../auth/auth.types';
import { BillingService } from './billing.service';
import { FiscalDocumentService } from './fiscal-document.service';
import type { CreateTaxDocumentRequest } from './billing.types';
import { TenantContextService } from '../../common/tenant-context.service';

@Controller('integrations/billing')
@UseGuards(AuthGuard, PermissionsGuard)
export class BillingController {
  constructor(
    private readonly billingService: BillingService,
    private readonly fiscalDocService: FiscalDocumentService,
    private readonly tenantContext: TenantContextService,
  ) {}

  /**
   * POST /integrations/billing/tax-document
   * Create tax invoice / receipt in iCount and store locally.
   */
  @Post('tax-document')
  @RequirePermissions('sales_order.read', 'balances.write')
  createTaxDocument(
    @CurrentUser() user: AuthUser,
    @Body() body: CreateTaxDocumentRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.billingService.createTaxDocument(
      this.tenantContext.getTenantId(),
      body,
      user,
      idempotencyKey,
    );
  }

  /**
   * GET /integrations/billing/documents?entityType=sales_order&entityId=xxx
   */
  @Get('documents')
  @RequirePermissions('sales_order.read')
  listForEntity(
    @CurrentUser() user: AuthUser,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
  ) {
    return this.fiscalDocService.listForEntity(this.tenantContext.getTenantId(), entityType, entityId);
  }

  /**
   * GET /integrations/billing/documents/company/:companyId
   */
  @Get('documents/company/:companyId')
  @RequirePermissions('companies.read')
  listForCompany(
    @CurrentUser() user: AuthUser,
    @Param('companyId') companyId: string,
  ) {
    return this.fiscalDocService.listForCompany(this.tenantContext.getTenantId(), companyId);
  }

  @Get('documents/company/:companyId/sync-status')
  @RequirePermissions('companies.read')
  companySyncSummary(@Param('companyId', new ParseUUIDPipe()) companyId: string) {
    return this.fiscalDocService.companySyncSummary(this.tenantContext.getTenantId(), companyId);
  }

  /**
   * GET /integrations/billing/documents/recent
   */
  @Get('documents/recent')
  @RequirePermissions('sales_order.read')
  listRecent(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
  ) {
    return this.fiscalDocService.listRecent(this.tenantContext.getTenantId(), limit ? parseInt(limit) : 50);
  }
}
