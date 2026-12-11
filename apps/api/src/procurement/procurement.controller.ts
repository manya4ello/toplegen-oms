import { evaluateSupplierPrice, readSupplierPriceSchedule } from './supplier-price-tiers';
import { SupplierTierVisibilityInterceptor } from '../auth/supplier-tier-visibility';
import { DirectTradeDraftService } from './direct-trade-draft.service';
import type { UpdateDirectTradeSourceMail } from './direct-trade-source-mail';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Inject,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { ProcurementService } from './procurement.service';
import { HideDirectTradeCost } from './direct-trade-cost-visibility';
import { ProcurementComparisonService } from './comparison.service';
import type {
  AwardComparisonRequest,
  CreateDemandGroupRequest,
} from './comparison.types';
import type { UpdateSupplierOfferStatusRequest } from './procurement.types';
import type {
  AmendPurchaseOrderRequest,
  MapExternalPurchaseOrderLineRequest,
  CancelPurchaseOrderRequest,
  ConfirmPurchaseOrderRequest,
  RecordPurchaseOrderExceptionRequest,
  SendPurchaseOrderRequest,
} from './procurement.types';
import { ProcurementSourcingService } from './sourcing.service';
import type { CreateSourcingInquiriesRequest } from './sourcing.types';
import type { CreateDemandSourcingInquiriesRequest } from './sourcing.types';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { parseBooleanQueryParam } from '../common/query-params';
import { applySort } from '../common/sort';
import { SupplierInquiryDeliveryService } from './supplier-inquiry-delivery.service';
import type {
  CreateSupplierInquiryDeliveryRequest,
  ResolveSupplierInquiryDeliveryRequest,
} from './supplier-inquiry-delivery.types';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import type { UpdateDirectTradeDetailsRequest } from './direct-trade-details';
import type { FinancialCorrection } from './direct-trade-financial-correction';
import type {
  CreateDirectTradeRecordRequest,
  DirectTradeDraftInput,
  RestoreDirectTradeRecordRequest,
  VoidDirectTradeRecordRequest,
} from './direct-trade-record.types';
import { PurchaseOrderReceiptImportService } from './purchase-order-receipt-import.service';
import { PurchaseOrderReceiptReversalService } from './purchase-order-receipt-reversal.service';
import type {
  ConfirmPurchaseOrderReceiptImportRequest,
  PurchaseOrderReceiptColumnMapping,
  ReversePurchaseOrderReceiptImportRequest,
} from './purchase-order-receipt-import.types';
import { UTF8_FILE_NAMES } from '../common/upload-safety';
import { purchaseOrderItemView, purchaseOrderWorkspaceView } from './external-purchase-order-source-view';

const PURCHASE_ORDER_SORT_FIELDS = {
  poNo: (po: { poNo: string }) => po.poNo,
  status: (po: { status: string }) => po.status,
  supplier: (po: { supplierCompanyName: string }) => po.supplierCompanyName,
  supplierCompanyName: (po: { supplierCompanyName: string }) =>
    po.supplierCompanyName,
  amount: (po: { totalAmount: string }) => parseFloat(po.totalAmount) || 0,
  totalAmount: (po: { totalAmount: string }) => parseFloat(po.totalAmount) || 0,
  eta: (po: { etaDate: string }) => po.etaDate,
  etaDate: (po: { etaDate: string }) => po.etaDate,
  owner: (po: { responsibleUser: string }) => po.responsibleUser,
  responsibleUser: (po: { responsibleUser: string }) => po.responsibleUser,
};

@Controller()
@UseInterceptors(SupplierTierVisibilityInterceptor)
@UseGuards(AuthGuard, PermissionsGuard)
export class ProcurementController {
  @Inject(DirectTradeDraftService)
  private readonly drafts!: DirectTradeDraftService;

  constructor(
    private readonly procurementService: ProcurementService,
    private readonly comparisonService: ProcurementComparisonService,
    private readonly sourcingService: ProcurementSourcingService,
    private readonly inquiryDeliveryService: SupplierInquiryDeliveryService,
    private readonly purchaseOrderCommitmentService: PurchaseOrderCommitmentService,
    private readonly directTradeRecordService: DirectTradeRecordService,
    private readonly purchaseOrderReceiptImportService: PurchaseOrderReceiptImportService,
    private readonly purchaseOrderReceiptReversalService: PurchaseOrderReceiptReversalService,
  ) {}

  @HideDirectTradeCost()
  @Get('direct-trade-source-mail/options')
  @RequirePermissions('purchase_order.read', 'inbox.read')
  getSourceMailOptions(@CurrentUser() actor: AuthUser, @Query('kind') kind: string, @Query('q') q?: string, @Query('threadId') threadId?: string, @Query('cursor') cursor?: string) {
    return this.directTradeRecordService.sourceMailOptions(actor, kind, q, threadId, cursor);
  }

  @HideDirectTradeCost()
  @Get('direct-trade-drafts')
  @RequirePermissions('purchase_order.read')
  listDirectTradeDrafts(@CurrentUser() actor: AuthUser, @Query('q') q?: string,
    @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.drafts.list(actor, q, limit, offset);
  }

  @HideDirectTradeCost()
  @Get('direct-trade-drafts/:id')
  @RequirePermissions('purchase_order.read')
  getDirectTradeDraft(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.drafts.get(id, actor);
  }

  @HideDirectTradeCost()
  @Post('direct-trade-drafts')
  @RequirePermissions('purchase_order.write')
  createDirectTradeDraft(@Body() body: DirectTradeDraftInput, @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string, @Headers('x-direct-trade-expected-tenant-id') tenant?: string,
    @Headers('x-direct-trade-expected-user-id') user?: string) {
    return this.drafts.create(body, actor, key, false, tenant, user);
  }

  @HideDirectTradeCost()
  @Post('direct-trade-drafts/operation-lookup')
  @RequirePermissions('purchase_order.read', 'purchase_order.write')
  lookupDirectTradeDraft(@Body() body: DirectTradeDraftInput, @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string, @Headers('x-direct-trade-expected-tenant-id') tenant?: string,
    @Headers('x-direct-trade-expected-user-id') user?: string) {
    return this.drafts.create(body, actor, key, true, tenant, user);
  }

  @HideDirectTradeCost()
  @Patch('direct-trade-drafts/:id')
  @RequirePermissions('purchase_order.write')
  updateDirectTradeDraft(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>,
    @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.drafts.update(id, body, actor, key);
  }

  @HideDirectTradeCost()
  @Post('direct-trade-drafts/:id/confirm')
  @RequirePermissions('purchase_order.write')
  confirmDirectTradeDraft(@Param('id', ParseUUIDPipe) id: string, @Body() body: { expectedUpdatedAt?: string },
    @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    if (!body || Object.keys(body).some(name => name !== 'expectedUpdatedAt')) {
      throw new BadRequestException('Confirm accepts only expectedUpdatedAt');
    }
    return this.drafts.confirm(id, body.expectedUpdatedAt, actor, key);
  }

  @HideDirectTradeCost()
  @Get('direct-trade-records')
  @RequirePermissions('purchase_order.read')
  async listDirectTradeRecords(
    @Query('q') q?: string,
    @Query('mode') mode?: string,
    @Query('includeVoided') includeVoided?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('trackingStage') trackingStage?: string,
    @Query('arrival') arrival?: string,
    @CurrentUser() actor?: AuthUser,
    @Query('paymentStatus') paymentStatus?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.directTradeRecordService.listPage(
      q,
      mode,
      parseBooleanQueryParam(includeVoided, 'includeVoided') ?? false,
      sort,
      limit,
      offset,
      { stage: trackingStage, arrival, ...(paymentStatus && { paymentStatus }) },
      actor,
    );
  }

  @HideDirectTradeCost()
  @Get('direct-trade-records/:id')
  @RequirePermissions('purchase_order.read')
  getDirectTradeRecord(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.directTradeRecordService.get(id, actor);
  }

  @HideDirectTradeCost()
  @Post('direct-trade-records/operation-lookup')
  @RequirePermissions('purchase_order.read', 'purchase_order.write')
  findDirectTradeCreateOutcome(
    @Body() body: CreateDirectTradeRecordRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directTradeRecordService.findCreateOutcome(body, actor, idempotencyKey);
  }

  @HideDirectTradeCost()
  @Post('direct-trade-records')
  @RequirePermissions('purchase_order.write')
  createDirectTradeRecord(
    @Body() body: CreateDirectTradeRecordRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-direct-trade-expected-tenant-id') expectedTenantId?: string,
    @Headers('x-direct-trade-expected-user-id') expectedUserId?: string,
  ) {
    if (Boolean(expectedTenantId) !== Boolean(expectedUserId)) {
      throw new BadRequestException('Both expected owner headers are required together');
    }
    return this.directTradeRecordService.create(
      body, actor, idempotencyKey,
      expectedTenantId && expectedUserId
        ? { tenantId: expectedTenantId, userId: expectedUserId }
        : undefined,
    );
  }

  @HideDirectTradeCost()
  @Patch('direct-trade-records/:id/details')
  @RequirePermissions('purchase_order.write')
  updateDirectTradeDetails(
    @Param('id') id: string, @Body() body: UpdateDirectTradeDetailsRequest,
    @CurrentUser() actor: AuthUser, @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directTradeRecordService.updateDetails(id, body, actor, idempotencyKey);
  }

  @HideDirectTradeCost()
  @Patch('direct-trade-records/:id/financial-correction')
  @RequirePermissions('purchase_order.write', 'pricing.cost.read')
  correctDirectTradeFinancialFacts(@Param('id') id: string, @Body() body: FinancialCorrection, @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.directTradeRecordService.correctFinancialFacts(id, body, actor, key);
  }

  @HideDirectTradeCost()
  @Get('direct-trade-records/:id/financial-correction')
  @RequirePermissions('purchase_order.write', 'pricing.cost.read')
  getDirectTradeFinancialCorrection(@Param('id') id: string, @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.directTradeRecordService.getFinancialCorrection(id, actor, key);
  }

  @HideDirectTradeCost()
  @Patch('direct-trade-records/:id/source-mail')
  @RequirePermissions('purchase_order.write')
  addDirectTradeSourceMail(
    @Param('id') id: string, @Body() body: UpdateDirectTradeSourceMail,
    @CurrentUser() actor: AuthUser, @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directTradeRecordService.addSourceMail(id, body, actor, idempotencyKey);
  }

  @HideDirectTradeCost()
  @Patch('direct-trade-records/:id/void')
  @RequirePermissions('purchase_order.write')
  voidDirectTradeRecord(
    @Param('id') id: string,
    @Body() body: VoidDirectTradeRecordRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directTradeRecordService.void(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  // A mistaken void used to be permanent, so the only repair was a third copy
  // of the same invoice (BUG-189).
  @HideDirectTradeCost()
  @Patch('direct-trade-records/:id/restore')
  @RequirePermissions('purchase_order.write')
  restoreDirectTradeRecord(
    @Param('id') id: string,
    @Body() body: RestoreDirectTradeRecordRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directTradeRecordService.restore(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Get('procurement/workspace')
  @RequirePermissions('purchase_order.read')
  async getProcurementWorkspace(@Query('companyId') companyId?: string, @CurrentUser() actor?: AuthUser) {
    const workspace = await this.procurementService.getProcurementWorkspace(companyId, actor);
    return { ...workspace, purchaseOrders: workspace.purchaseOrders.map(item => purchaseOrderItemView(item, actor)) };
  }

  @Get('purchase-orders')
  @RequirePermissions('purchase_order.read')
  async listPurchaseOrders(
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.procurementService.listPurchaseOrders(q, actor);
    const views = items.map(item => purchaseOrderItemView(item, actor));
    return paginateArray(
      applySort(views, sort, PURCHASE_ORDER_SORT_FIELDS),
      offset,
      limit,
    );
  }

  @Get('purchase-orders/:id/workspace')
  @RequirePermissions('purchase_order.read')
  async getPurchaseOrderWorkspace(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return purchaseOrderWorkspaceView(await this.purchaseOrderCommitmentService.getWorkspace(id, actor), actor);
  }

  @Post('purchase-orders/:id/receipt-imports/preview')
  @RequirePermissions(
    'purchase_order.read',
    'purchase_order.write',
    'inventory.read',
  )
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  previewPurchaseOrderReceiptImport(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() body: { mappingJson?: string },
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    let mapping: PurchaseOrderReceiptColumnMapping;
    try {
      mapping = JSON.parse(body.mappingJson ?? '') as PurchaseOrderReceiptColumnMapping;
    } catch {
      throw new BadRequestException('mappingJson must be valid JSON');
    }
    return this.purchaseOrderReceiptImportService.preview(
      id,
      file,
      mapping,
      actor,
      idempotencyKey,
    );
  }

  @Get('purchase-orders/:id/receipt-imports')
  @RequirePermissions('purchase_order.read', 'inventory.read')
  getPurchaseOrderReceiptImports(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.purchaseOrderReceiptReversalService.history(id, actor);
  }

  @Post('purchase-orders/:id/receipt-imports/:importId/reverse')
  @RequirePermissions('purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write')
  async reversePurchaseOrderReceiptImport(@Param('id') id: string, @Param('importId') importId: string, @Body() body: ReversePurchaseOrderReceiptImportRequest, @Headers('idempotency-key') idempotencyKey: string | undefined, @CurrentUser() actor: AuthUser) {
    const result = await this.purchaseOrderReceiptReversalService.reverse(id, importId, body, actor, idempotencyKey);
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  // Confirming applies the receipt: it writes inventory movements and moves
  // received quantity onto the order lines. Previewing stages a file and moves
  // nothing, which is why only this half asks for the warehouse write.
  @Post('purchase-orders/:id/receipt-imports/:importId/confirm')
  @RequirePermissions(
    'purchase_order.read',
    'purchase_order.write',
    'inventory.read',
    'inventory.write',
  )
  async confirmPurchaseOrderReceiptImport(
    @Param('id') id: string,
    @Param('importId') importId: string,
    @Body() body: ConfirmPurchaseOrderReceiptImportRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    const result = await this.purchaseOrderReceiptImportService.confirm(
      id,
      importId,
      body,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Post('purchase-orders/:id/send')
  @RequirePermissions('purchase_order.write', 'tasks.write')
  async sendPurchaseOrder(
    @Param('id') id: string,
    @Body() body: SendPurchaseOrderRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.send(
      id,
      body,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Patch('purchase-orders/:id/amend')
  @RequirePermissions('purchase_order.write', 'tasks.write')
  async amendPurchaseOrder(
    @Param('id') id: string,
    @Body() body: AmendPurchaseOrderRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.amend(
      id,
      body,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Patch('purchase-orders/:id/lines/:lineId/catalog-product')
  @RequirePermissions('purchase_order.write')
  async mapExternalPurchaseOrderLine(
    @Param('id') id: string,
    @Param('lineId') lineId: string,
    @Body() body: MapExternalPurchaseOrderLineRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.mapExternalLineProduct(
      id, lineId, body, actor, idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return purchaseOrderWorkspaceView(result, actor);
  }

  @Post('purchase-orders/from-offer/:offerId')
  @RequirePermissions('purchase_order.write')
  createPurchaseOrder(
    @Param('offerId') offerId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.procurementService.createPurchaseOrderFromOffer(offerId, actor);
  }

  @Patch('purchase-orders/:id/status')
  @RequirePermissions('purchase_order.write')
  updatePurchaseOrderStatus(
    @Param('id') id: string,
    @Body() body: { status: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.procurementService.updatePurchaseOrderStatus(
      id,
      body.status,
      actor,
    );
  }

  @Patch('purchase-orders/:id/confirm')
  @RequirePermissions('purchase_order.write', 'tasks.write')
  async confirmPurchaseOrder(
    @Param('id') id: string,
    @Body() body: ConfirmPurchaseOrderRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.confirm(
      id,
      body,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Post('purchase-orders/:id/exceptions')
  @RequirePermissions('purchase_order.write', 'tasks.write')
  async recordPurchaseOrderException(
    @Param('id') id: string,
    @Body() body: RecordPurchaseOrderExceptionRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.recordException(
      id,
      body,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Post('purchase-orders/:id/cancel')
  @RequirePermissions('purchase_order.write', 'tasks.write')
  async cancelPurchaseOrder(
    @Param('id') id: string,
    @Body() body: CancelPurchaseOrderRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.cancel(
      id,
      body,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Patch('purchase-orders/:id/lines/:lineId/landed-costs')
  @RequirePermissions('purchase_order.write')
  updateLineLandedCosts(
    @Param('id') id: string,
    @Param('lineId') lineId: string,
    @Body()
    body: {
      freightCost?: number;
      customsCost?: number;
      brokerFee?: number;
      otherCost?: number;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.procurementService.updateLineLandedCosts(
      id,
      lineId,
      body,
      actor,
    );
  }

  @Patch('purchase-orders/:id/lines/:lineId/substitution')
  @RequirePermissions('purchase_order.write')
  setLineSubstitution(
    @Param('id') id: string,
    @Param('lineId') lineId: string,
    @Body() body: { alternativeProductName: string | null },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.procurementService.setLineSubstitution(
      id,
      lineId,
      body.alternativeProductName,
      actor,
    );
  }

  @Post('procurement/inquiries')
  @RequirePermissions('purchase_order.write')
  createInquiry(
    @Body()
    body: {
      supplierCompanyName: string;
      responsibleUser?: string;
      linkedOrderNo?: string;
      notes?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    if (!body.supplierCompanyName?.trim())
      throw new BadRequestException('Supplier company name is required');
    return this.procurementService.createInquiry(body, actor);
  }

  @Get('procurement/rfqs/:rfqId/eligible-suppliers')
  @RequirePermissions(
    'rfq.read',
    'companies.read',
    'products.read',
    'purchase_order.read',
  )
  getEligibleSuppliers(
    @Param('rfqId') rfqId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.sourcingService.getEligibleSuppliers(rfqId, actor);
  }

  @Post('procurement/rfqs/:rfqId/inquiries')
  @RequirePermissions(
    'rfq.read',
    'companies.read',
    'products.read',
    'purchase_order.write',
  )
  createSourcingInquiries(
    @Param('rfqId') rfqId: string,
    @Body() body: CreateSourcingInquiriesRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.sourcingService.createInquiries(
      rfqId,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Get('procurement/demand-groups/:demandGroupId/eligible-suppliers')
  @RequirePermissions(
    'sales_order.read',
    'companies.read',
    'products.read',
    'purchase_order.read',
  )
  getEligibleDemandSuppliers(
    @Param('demandGroupId') demandGroupId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.sourcingService.getEligibleDemandSuppliers(
      demandGroupId,
      actor,
    );
  }

  @Post('procurement/demand-groups/:demandGroupId/inquiries')
  @RequirePermissions(
    'sales_order.read',
    'companies.read',
    'products.read',
    'purchase_order.read',
    'purchase_order.write',
  )
  createDemandSourcingInquiries(
    @Param('demandGroupId') demandGroupId: string,
    @Body() body: CreateDemandSourcingInquiriesRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.sourcingService.createDemandInquiries(
      demandGroupId,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Get('procurement/inquiries/:id/delivery-context')
  @RequirePermissions('purchase_order.read', 'companies.read')
  getSupplierInquiryDeliveryContext(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Query('language') language?: string,
  ) {
    return this.inquiryDeliveryService.getContext(id, actor, language);
  }

  @Post('procurement/inquiries/:id/deliveries')
  @RequirePermissions(
    'purchase_order.read',
    'purchase_order.write',
    'companies.read',
    'email.send',
    'tasks.write',
  )
  createSupplierInquiryDelivery(
    @Param('id') id: string,
    @Body() body: CreateSupplierInquiryDeliveryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.inquiryDeliveryService.createDelivery(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Post('procurement/inquiry-deliveries/:id/resolve')
  @RequirePermissions(
    'purchase_order.read',
    'purchase_order.write',
    'companies.read',
    'email.send',
    'tasks.write',
  )
  resolveSupplierInquiryDelivery(
    @Param('id') id: string,
    @Body() body: ResolveSupplierInquiryDeliveryRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.inquiryDeliveryService.resolveUnknown(
      id,
      body,
      actor,
      idempotencyKey,
    );
  }

  /* ── FEAT-088 — comparison matrix ─────────────────────────────────── */

  @Get('procurement/demand-groups')
  @RequirePermissions('purchase_order.read')
  listDemandGroups() {
    return this.comparisonService.listDemandGroups();
  }

  @Post('procurement/demand-groups')
  @RequirePermissions('purchase_order.write')
  createDemandGroup(
    @Body() body: CreateDemandGroupRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.comparisonService.createDemandGroup(body, actor);
  }

  @Post('procurement/supplier-price-preview')
  @RequirePermissions('pricing.cost.read', 'pricing.supplier_terms.read')
  previewSupplierPrice(@Body() body: { schedule?: unknown; quantity?: string }) {
    return evaluateSupplierPrice(readSupplierPriceSchedule(body?.schedule), body?.quantity ?? '');
  }

  @Get('procurement/comparison/:demandGroupId')
  @RequirePermissions('purchase_order.read')
  getComparison(@Param('demandGroupId') demandGroupId: string) {
    return this.comparisonService.getComparison(demandGroupId);
  }

  @Post('procurement/comparison/:demandGroupId/award')
  @RequirePermissions('purchase_order.write')
  awardComparison(
    @Param('demandGroupId') demandGroupId: string,
    @Body() body: AwardComparisonRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.comparisonService.award(
      demandGroupId,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Post('procurement/demand-groups/:demandGroupId/purchase-orders')
  @RequirePermissions('purchase_order.write', 'tasks.write')
  async convertDemandAwardsToPurchaseOrders(
    @Param('demandGroupId') demandGroupId: string,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const result = await this.purchaseOrderCommitmentService.convertAwards(
      demandGroupId,
      actor,
      idempotencyKey,
    );
    this.procurementService.invalidateCurrentTenantBucket();
    return result;
  }

  @Get('supplier-offers/:offerId/status')
  @RequirePermissions('purchase_order.write')
  getOfferStatus(@Param('offerId') offerId: string, @CurrentUser() actor: AuthUser) {
    return this.procurementService.getOfferStatus(offerId, actor);
  }

  @Post('supplier-offers/:offerId/status')
  @RequirePermissions('purchase_order.write')
  updateOfferStatus(
    @Param('offerId') offerId: string,
    @Body() body: UpdateSupplierOfferStatusRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!['under_review', 'reviewed', 'rejected'].includes(body.status)) {
      throw new BadRequestException(
        'status must be under_review, reviewed, or rejected',
      );
    }
    return this.procurementService.updateOfferStatus(offerId, body, actor);
  }
}
