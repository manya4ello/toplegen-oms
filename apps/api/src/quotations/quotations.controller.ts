import type { ParticipantsInput } from '../common/transaction-participants';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  GoneException,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { QuotationsService } from './quotations.service';
import { QuotationDeliveryService } from './quotation-delivery.service';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { applySort } from '../common/sort';
import { IdempotencyService } from '../common/idempotency.service';
import type {
  CreateQuotationRequest,
  DecideQuotationApprovalDto,
  RequestQuotationApprovalDto,
  UpdateQuotationRowsCommand,
  UpdateQuotationVatRuleCommand,
  UpdateDocumentLegalStatusDto,
} from './quotations.types';
import type {
  CreateQuotationDeliveryRequest,
  ResolveQuotationDeliveryRequest,
} from './quotation-delivery.types';

const QUOTATION_SORT_FIELDS = {
  quotationNo: (q: { quotationNo: string }) => q.quotationNo,
  status: (q: { status: string }) => q.status,
  customer: (q: { requesterCompanyName: string }) => q.requesterCompanyName,
  requesterCompanyName: (q: { requesterCompanyName: string }) =>
    q.requesterCompanyName,
  amount: (q: { totalAmount: string }) => parseFloat(q.totalAmount) || 0,
  totalAmount: (q: { totalAmount: string }) => parseFloat(q.totalAmount) || 0,
  validUntil: (q: { validUntil: string }) => q.validUntil,
  owner: (q: { responsibleUser: string }) => q.responsibleUser,
  responsibleUser: (q: { responsibleUser: string }) => q.responsibleUser,
};

@Controller('quotations')
@UseGuards(AuthGuard, PermissionsGuard)
export class QuotationsController {
  constructor(
    private readonly quotationsService: QuotationsService,
    private readonly idempotencyService: IdempotencyService,
    private readonly quotationDeliveryService: QuotationDeliveryService,
  ) {}

  @Get()
  @RequirePermissions('quotation.read')
  async listQuotations(
    @Query('q') q?: string,
    @Query('companyId') companyId?: string,
    @Query('status') status?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('linkedRfqId') linkedRfqId?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.quotationsService.listQuotations(
      q,
      companyId,
      status,
      linkedRfqId,
    );
    return paginateArray(
      applySort(items, sort, QUOTATION_SORT_FIELDS),
      offset,
      limit,
    );
  }

  /** Active tenant rules that can be pinned to a quotation by a sales user. */
  @Get('vat-rules')
  @RequirePermissions('quotation.read')
  async listQuotationVatRules() {
    return { rules: await this.quotationsService.listSelectableVatRules() };
  }

  @Get(':id')
  @RequirePermissions('quotation.read')
  getQuotation(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.quotationsService.getQuotationWorkspace(id, actor);
  }

  @Get(':id/workspace')
  @RequirePermissions('quotation.read')
  getQuotationWorkspace(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.quotationsService.getQuotationWorkspace(id, actor);
  }

  @Get(':id/revisions/:revisionId/supplier-tiers')
  @RequirePermissions('quotation.read', 'pricing.cost.read', 'pricing.supplier_terms.read')
  revisionSupplierTiers(@Param('id') id: string, @Param('revisionId') revisionId: string, @CurrentUser() actor: AuthUser) {
    return this.quotationsService.getRevisionSupplierTiers(id, revisionId, actor);
  }

  @Get(':id/pricing-preview')
  @RequirePermissions('quotation.read')
  async getPricingPreview(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return (await this.quotationsService.getQuotationWorkspace(id, actor))
      .pricingPreview;
  }

  @Post('from-rfq/:rfqId')
  @RequirePermissions('quotation.manage')
  createFromRfq(@Param('rfqId') rfqId: string, @CurrentUser() actor: AuthUser) {
    return this.quotationsService.createFromRfq(rfqId, actor);
  }

  @Post()
  @RequirePermissions('quotation.manage')
  createQuotation(
    @Body()
    body: CreateQuotationRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.quotationsService.createQuotation(body, actor);
  }

  @Get(':id/delivery-context')
  @RequirePermissions('quotation.read', 'companies.read')
  getDeliveryContext(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Query('language') language?: string,
  ) {
    return this.quotationDeliveryService.getContext(id, actor, language);
  }

  @Post(':id/send')
  @RequirePermissions('quotation.manage', 'email.send')
  sendQuotation(
    @Param('id') id: string,
    @Body() body: CreateQuotationDeliveryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.quotationDeliveryService.createDelivery(
      id,
      body,
      actor,
      this.requireDeliveryIdempotencyKey(idempotencyKey),
    );
  }

  @Get('deliveries/:deliveryId/lookup')
  @RequirePermissions('quotation.manage', 'email.send')
  lookupQuotationDelivery(
    @Param('deliveryId') deliveryId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.quotationDeliveryService.lookupDelivery(deliveryId, actor);
  }

  @Post('deliveries/:deliveryId/resolve')
  @RequirePermissions('quotation.manage', 'email.send')
  resolveQuotationDelivery(
    @Param('deliveryId') deliveryId: string,
    @Body() body: ResolveQuotationDeliveryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.quotationDeliveryService.resolveUnknown(
      deliveryId,
      body,
      actor,
      this.requireDeliveryIdempotencyKey(idempotencyKey),
    );
  }

  @Post(':id/create-revision')
  @RequirePermissions('quotation.manage')
  createRevision(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.quotationsService.createRevision(id, actor);
  }

  @Post(':id/recalculate-pricing')
  @RequirePermissions('quotation.manage')
  recalculatePricing(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.quotationsService.recalculatePricing(id, actor);
  }

  @Get(':id/conversion-preview')
  @RequirePermissions('quotation.read', 'sales_order.manage')
  conversionPreview(@Param('id') id: string) { return this.quotationsService.getConversionPreview(id); }

  @Patch(':id/participants')
  @RequirePermissions('quotation.manage', 'companies.read')
  async updateParticipants(@Param('id') id: string, @Body() body: { revisionId: string; revisionNo: number; baseSnapshotHash: string; participants: ParticipantsInput }, @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    return (await this.idempotencyService.run({ tenantId: actor.tenantId, userId: actor.id, key: this.requireRowsIdempotencyKey(key), method: 'PATCH', path: `/quotations/${id}/participants`, requestBody: body }, () => this.quotationsService.updateParticipants(id, body, actor))).response;
  }

  @Patch(':id/rows')
  @RequirePermissions('quotation.manage')
  async updateRevisionRows(
    @Param('id') id: string,
    @Body() body: UpdateQuotationRowsCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireRowsIdempotencyKey(idempotencyKey);
    return (
      await this.idempotencyService.run(
        {
          tenantId: actor.tenantId,
          userId: actor.id,
          key,
          method: 'PATCH',
          path: `/quotations/${id}/rows`,
          requestBody: body,
        },
        () => this.quotationsService.updateRevisionRows(id, body, actor),
      )
    ).response;
  }

  @Patch(':id/vat-rule')
  @RequirePermissions('quotation.manage')
  updateQuotationVatRule(
    @Param('id') id: string,
    @Body() body: UpdateQuotationVatRuleCommand,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.quotationsService.updateVatRule(id, body, actor);
  }

  @Patch(':id/lines')
  @RequirePermissions('quotation.manage')
  updateRevisionLines(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ): never {
    void body;
    void actor;
    throw new GoneException({
      code: 'QUOTATION_ROWS_ENDPOINT_REQUIRED',
      message:
        'Legacy quotation line mutation was retired; use PATCH /quotations/:id/rows with revision hash and Idempotency-Key',
      quotationId: id,
      suggestedActions: [
        'reload_quotation_workspace',
        'save_via_rows_endpoint',
      ],
    });
  }

  @Post(':id/request-approval')
  @RequirePermissions('quotation.manage')
  async requestApproval(
    @Param('id') id: string,
    @Body() body: RequestQuotationApprovalDto,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return (
      await this.idempotencyService.run(
        {
          tenantId: actor.tenantId,
          userId: actor.id,
          key,
          method: 'POST',
          path: `/quotations/${id}/request-approval`,
          requestBody: body,
        },
        () => this.quotationsService.requestApproval(id, body, actor, key),
      )
    ).response;
  }

  @Post(':id/approve')
  @RequirePermissions('quotation.approve')
  async approveQuotation(
    @Param('id') id: string,
    @Body() body: DecideQuotationApprovalDto,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return (
      await this.idempotencyService.run(
        {
          tenantId: actor.tenantId,
          userId: actor.id,
          key,
          method: 'POST',
          path: `/quotations/${id}/approve`,
          requestBody: body,
        },
        () => this.quotationsService.approveQuotation(id, body, actor, key),
      )
    ).response;
  }

  @Post(':id/reject-approval')
  @RequirePermissions('quotation.approve')
  async rejectQuotationApproval(
    @Param('id') id: string,
    @Body() body: DecideQuotationApprovalDto,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return (
      await this.idempotencyService.run(
        {
          tenantId: actor.tenantId,
          userId: actor.id,
          key,
          method: 'POST',
          path: `/quotations/${id}/reject-approval`,
          requestBody: body,
        },
        () =>
          this.quotationsService.rejectQuotationApproval(id, body, actor, key),
      )
    ).response;
  }

  @Patch(':id/validity')
  @RequirePermissions('quotation.manage')
  updateValidUntil(
    @Param('id') id: string,
    @Body() body: { validUntil: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.quotationsService.updateValidUntil(id, body.validUntil, actor);
  }

  @Patch(':id/document-status')
  @RequirePermissions('quotation.manage')
  updateDocumentLegalStatus(
    @Param('id') id: string,
    @Body() body: UpdateDocumentLegalStatusDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.quotationsService.updateDocumentLegalStatus(id, body, actor);
  }

  private requireIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for quotation approval actions',
      });
    }
    return key;
  }

  private requireDeliveryIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for quotation delivery actions',
      });
    }
    return key;
  }

  private requireRowsIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for quotation row changes',
      });
    }
    if (key.length > 160) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 160 characters or less',
      });
    }
    return key;
  }
}
