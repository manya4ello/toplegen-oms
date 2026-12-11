import { DirectTradeDraftService } from '../procurement/direct-trade-draft.service';
import type { UpdateDirectTradeSourceMail } from '../procurement/direct-trade-source-mail';
import type { ParticipantsInput } from '../common/transaction-participants';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Inject,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { AllowCustomerOrderCommission, AllowServicePrincipal } from '../auth/service-principal.decorator';
import type { AuthUser } from '../auth/auth.types';
import { BalancesService } from '../balances/balances.service';
import { IdempotencyService } from '../common/idempotency.service';
import { paginateArray, parsePaginationParams } from '../common/pagination';
import { parseBooleanQueryParam } from '../common/query-params';
import { LogisticsService } from '../logistics/logistics.service';
import { ProcurementService } from '../procurement/procurement.service';
import { buyerNameCorrectionDetails, type CorrectDirectTradeBuyerNameRequest } from '../procurement/direct-trade-details';
import { HideDirectTradeCost } from '../procurement/direct-trade-cost-visibility';
import { PurchaseOrderCommitmentService } from '../procurement/purchase-order-commitment.service';
import {
  purchaseOrderItemView,
  purchaseOrderWorkspaceView,
} from '../procurement/external-purchase-order-source-view';
import {
  servicePurchaseOrderItemView,
  servicePurchaseOrderMatches,
  servicePurchaseOrderWorkspaceView,
  serviceQuotationListItemView,
  serviceQuotationWorkspaceView,
  serviceShipmentMatches,
  serviceShipmentView,
  serviceDirectTradeView,
} from './service-principal-views';
import { DirectTradeRecordService } from '../procurement/direct-trade-record.service';
import type {
  CreateDirectTradeRecordRequest,
  DirectTradeDraftInput,
  RestoreDirectTradeRecordRequest,
  VoidDirectTradeRecordRequest,
} from '../procurement/direct-trade-record.types';
import { ProcurementSourcingService } from '../procurement/sourcing.service';
import type { CreateDemandSourcingInquiriesRequest } from '../procurement/sourcing.types';
import { QuotationsService } from '../quotations/quotations.service';
import { normalizeLinkedRfqId } from '../quotations/quotations.types';
import type {
  CreateQuotationRequest,
  DecideQuotationApprovalDto,
  RequestQuotationApprovalDto,
} from '../quotations/quotations.types';
import { ReportsService } from '../reports/reports.service';
import type { UpdateSalesOrderNotesRequest } from '../sales-orders/sales-order-notes';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { TasksService } from '../tasks/tasks.service';
import type { CreateTaskRequest, UpdateTaskRequest } from '../tasks/tasks.types';
import { SalesOrderStatusService } from './sales-order-status.service';

type PublicTaskUpdateRequest = Pick<
  UpdateTaskRequest,
  | 'correctiveAction'
  | 'assigneeId'
  | 'status'
  | 'priority'
  | 'dueDate'
  | 'notes'
  | 'nextAction'
  | 'waitingPartyType'
  | 'waitingPartyId'
  | 'waitingPartyName'
  | 'waitingReason'
  | 'exceptionReason'
  | 'staleAt'
>;

interface PublicCreateQuotationRequest extends Omit<CreateQuotationRequest, 'copyRfqLines'> {
  currencyCode: string;
  lines?: Array<{
    requestedText: string;
    quantity?: number | null;
    uom?: string;
    productName?: string | null;
    unitPrice: number;
  }>;
  totalAmount?: number;
}

@Controller('api/v1')
@UseGuards(AuthGuard, PermissionsGuard)
export class OperationalApiController {
  @Inject(DirectTradeDraftService)
  private readonly drafts!: DirectTradeDraftService;

  constructor(
    private readonly tasksService: TasksService,
    private readonly quotationsService: QuotationsService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly procurementService: ProcurementService,
    private readonly procurementSourcingService: ProcurementSourcingService,
    private readonly purchaseOrderCommitmentService: PurchaseOrderCommitmentService,
    private readonly directTradeRecordService: DirectTradeRecordService,
    private readonly logisticsService: LogisticsService,
    private readonly balancesService: BalancesService,
    private readonly reportsService: ReportsService,
    private readonly idempotencyService: IdempotencyService,
    private readonly salesOrderStatusService: SalesOrderStatusService,
  ) {}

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
  @AllowServicePrincipal()
  @RequirePermissions('purchase_order.read')
  async listDirectTradeRecords(
    @Query('q') q?: string,
    @Query('mode') mode?: string,
    @Query('includeVoided') includeVoided?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    if (actor?.principalType === 'service') {
      if (sort?.trim() && !['record_asc', 'record_desc', 'created_asc', 'created_desc', 'arrival_asc', 'arrival_desc'].includes(sort.trim())) {
        throw new BadRequestException('This sort is unavailable for service accounts');
      }
      // Search only fields this principal may see: a supplier query must not act as an oracle.
      const page = await this.directTradeRecordService.listPage(q, mode,
        parseBooleanQueryParam(includeVoided, 'includeVoided') ?? false, sort, limit, offset,
        { customerFacingSearch: true }, actor);
      return { ...page, items: page.items.map(serviceDirectTradeView) };
    }
    return this.directTradeRecordService.listPage(
      q,
      mode,
      parseBooleanQueryParam(includeVoided, 'includeVoided') ?? false,
      sort,
      limit,
      offset,
      undefined,
      actor,
    );
  }

  @HideDirectTradeCost()
  @Get('direct-trade-records/:id')
  @AllowServicePrincipal()
  @RequirePermissions('purchase_order.read')
  async getDirectTradeRecord(@Param('id') id: string, @CurrentUser() actor?: AuthUser) {
    const result = await this.directTradeRecordService.get(id, actor);
    return actor?.principalType === 'service' ? serviceDirectTradeView(result) : result;
  }

  @HideDirectTradeCost()
  @Post('direct-trade-records')
  @RequirePermissions('purchase_order.write')
  createDirectTradeRecord(
    @Body() body: CreateDirectTradeRecordRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directTradeRecordService.create(body, actor, idempotencyKey);
  }

  @HideDirectTradeCost()
  @Patch('direct-trade-records/:id/buyer-name')
  @RequirePermissions('purchase_order.write')
  correctDirectTradeBuyerName(
    @Param('id') id: string, @Body() body: CorrectDirectTradeBuyerNameRequest,
    @CurrentUser() actor: AuthUser, @Headers('idempotency-key') key?: string,
  ) {
    return this.directTradeRecordService.updateDetails(id, buyerNameCorrectionDetails(body), actor, key);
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
    return this.directTradeRecordService.void(id, body, actor, idempotencyKey);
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

  @Get('tasks')
  @AllowServicePrincipal()
  @RequirePermissions('tasks.read')
  listMyTasks(
    @CurrentUser() actor: AuthUser,
    @Query('includeCompleted') includeCompleted?: string,
  ) {
    return this.tasksService.getMyTasks(
      actor.id,
      parseBooleanQueryParam(includeCompleted, 'includeCompleted') ?? false,
    );
  }

  @Post('tasks')
  @AllowServicePrincipal()
  @RequirePermissions('tasks.write')
  createTask(
    @Body() body: CreateTaskRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    this.rejectExecutorFields(body as unknown as Record<string, unknown>);
    return this.runIdempotent(
      actor,
      idempotencyKey,
      'POST',
      '/api/v1/tasks',
      body,
      () => this.tasksService.createTask(body, actor),
    );
  }

  @Get('tasks/assignees')
  @AllowServicePrincipal()
  @RequirePermissions('tasks.read')
  async listTaskAssignees() {
    const { items } = await this.tasksService.listAssignees(true);
    return { items: items.map(({ id, displayName, roles }) => ({ id, displayName, roles })) };
  }

  @Get('tasks/:id')
  @AllowServicePrincipal()
  @RequirePermissions('tasks.read')
  getTask(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.tasksService.getTask(id, actor);
  }

  @Patch('tasks/:id')
  @RequirePermissions('tasks.write')
  updateTask(
    @Param('id') id: string,
    @Body() rawBody: Record<string, unknown>,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const body = this.normalizeTaskUpdate(rawBody);
    return this.runIdempotent(
      actor,
      idempotencyKey,
      'PATCH',
      `/api/v1/tasks/${id}`,
      body,
      () => this.tasksService.updateTask(id, body, actor),
    );
  }

  @Get('quotations')
  @AllowServicePrincipal()
  @RequirePermissions('quotation.read')
  async listQuotations(
    @Query('q') q?: string,
    @Query('companyId') companyId?: string,
    @Query('status') status?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('linkedRfqId') linkedRfqId?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.quotationsService.listQuotations(
      q,
      companyId,
      status,
      linkedRfqId,
    );
    if (actor?.principalType === 'service') {
      const visible = await this.quotationsService.getServiceVisiblePriceIds(actor.id);
      return paginateArray(
        items.map((item) => serviceQuotationListItemView(item, visible)),
        offset,
        limit,
      );
    }
    return paginateArray(items, offset, limit);
  }

  @Get('quotations/:id')
  @AllowServicePrincipal()
  @RequirePermissions('quotation.read')
  async getQuotation(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    const workspace = await this.quotationsService.getQuotationWorkspace(id, actor);
    if (actor.principalType !== 'service') return workspace;
    return serviceQuotationWorkspaceView(
      workspace,
      await this.quotationsService.getServiceVisiblePriceIds(actor.id),
    );
  }

  @Patch('quotations/:id/participants')
  @RequirePermissions('quotation.manage', 'companies.read')
  updateQuotationParticipants(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: { revisionId: string; revisionNo: number; baseSnapshotHash: string; participants: ParticipantsInput }, @Headers('idempotency-key') key?: string) {
    return this.runIdempotent(actor, key, 'PATCH', `/api/v1/quotations/${id}/participants`, body, () => this.quotationsService.updateParticipants(id, body, actor));
  }

  @Get('quotations/:id/conversion-preview')
  @RequirePermissions('quotation.read', 'sales_order.manage')
  conversionPreview(@Param('id') id: string) { return this.quotationsService.getConversionPreview(id); }

  @Post('sales-orders/from-quotation/:id')
  @RequirePermissions('sales_order.manage', 'quotation.read')
  convertQuotation(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: { revisionId: string; revisionNo: number; revisionSnapshotHash: string }, @Headers('idempotency-key') key?: string) {
    return this.runIdempotent(actor, key, 'POST', `/api/v1/sales-orders/from-quotation/${id}`, body, () => this.salesOrdersService.createFromQuotation(id, actor, undefined, body));
  }

  @Post('quotations')
  @AllowServicePrincipal()
  @RequirePermissions('quotation.manage')
  createQuotation(
    @Body() rawBody: PublicCreateQuotationRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const body = this.normalizeExplicitQuotationCreate(rawBody);
    return this.runIdempotent(
      actor,
      idempotencyKey,
      'POST',
      '/api/v1/quotations',
      body,
      () => this.quotationsService.createQuotation(body, actor),
    );
  }

  @Post('quotations/from-rfq/:rfqId')
  @HttpCode(200)
  @RequirePermissions('quotation.manage')
  createQuotationFromAwardedRfq(
    @Param('rfqId') rfqId: string,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.runIdempotent(
      actor,
      idempotencyKey,
      'POST',
      `/api/v1/quotations/from-rfq/${rfqId}`,
      { rfqId },
      () => this.quotationsService.createFromRfq(rfqId, actor),
    );
  }

  @Post('quotations/:id/request-approval')
  @HttpCode(200)
  @RequirePermissions('quotation.manage')
  requestQuotationApproval(
    @Param('id') id: string,
    @Body() body: RequestQuotationApprovalDto,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return this.runIdempotent(
      actor,
      key,
      'POST',
      `/api/v1/quotations/${id}/request-approval`,
      body,
      () => this.quotationsService.requestApproval(id, body, actor, key),
    );
  }

  @Post('quotations/:id/approve')
  @HttpCode(200)
  @RequirePermissions('quotation.approve')
  approveQuotation(
    @Param('id') id: string,
    @Body() body: DecideQuotationApprovalDto,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return this.runIdempotent(
      actor,
      key,
      'POST',
      `/api/v1/quotations/${id}/approve`,
      body,
      () => this.quotationsService.approveQuotation(id, body, actor, key),
    );
  }

  @Post('quotations/:id/reject-approval')
  @HttpCode(200)
  @RequirePermissions('quotation.approve')
  rejectQuotationApproval(
    @Param('id') id: string,
    @Body() body: DecideQuotationApprovalDto,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return this.runIdempotent(
      actor,
      key,
      'POST',
      `/api/v1/quotations/${id}/reject-approval`,
      body,
      () =>
        this.quotationsService.rejectQuotationApproval(id, body, actor, key),
    );
  }

  @Get('sales-orders')
  @AllowServicePrincipal()
  @AllowCustomerOrderCommission()
  @RequirePermissions('sales_order.read')
  async listSalesOrders(
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('companyId') companyId?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return paginateArray(
      await this.salesOrdersService.listSalesOrders(q, status, companyId),
      offset,
      limit,
    );
  }

  @Get('sales-orders/:id/status')
  @AllowServicePrincipal()
  @RequirePermissions('sales_order.read')
  getSalesOrderStatus(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
    @Query('companyId') companyId?: string,
  ) {
    return this.salesOrderStatusService.getStatus(id, actor, companyId);
  }

  @Get('sales-orders/:id')
  @AllowServicePrincipal()
  @AllowCustomerOrderCommission()
  @RequirePermissions('sales_order.read')
  getSalesOrder(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.salesOrdersService.getSalesOrderWorkspace(id, actor);
  }

  @Patch('sales-orders/:id/notes')
  @RequirePermissions('sales_order.manage')
  updateSalesOrderNotes(@Param('id') id: string, @Body() body: UpdateSalesOrderNotesRequest,
    @CurrentUser() actor: AuthUser, @Headers('idempotency-key') idempotencyKey?: string) {
    const key = this.requireIdempotencyKey(idempotencyKey);
    return this.runIdempotent(actor, key, 'PATCH', `/api/v1/sales-orders/${id}/notes`, body,
      () => this.salesOrdersService.updateNotes(id, body, actor));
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
    return this.procurementSourcingService.getEligibleDemandSuppliers(
      demandGroupId,
      actor,
    );
  }

  @Post('procurement/demand-groups/:demandGroupId/inquiries')
  @HttpCode(200)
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
    return this.procurementSourcingService.createDemandInquiries(
      demandGroupId,
      body,
      actor,
      idempotencyKey,
    );
  }

  @Get('purchase-orders')
  @AllowServicePrincipal()
  @RequirePermissions('purchase_order.read')
  async listPurchaseOrders(
    @Query('q') q?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    // BUG-239: the same cost/terms projection as the internal routes.
    const items = await this.procurementService.listPurchaseOrders(q, actor);
    if (actor?.principalType === 'service') {
      return paginateArray(
        items
          .filter((item) => servicePurchaseOrderMatches(item, q))
          .map(servicePurchaseOrderItemView),
        offset,
        limit,
      );
    }
    return paginateArray(
      items.map((item) => purchaseOrderItemView(item, actor)),
      offset,
      limit,
    );
  }

  @Get('purchase-orders/:id')
  @AllowServicePrincipal()
  @RequirePermissions('purchase_order.read')
  async getPurchaseOrder(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    if (actor.principalType === 'service') {
      return servicePurchaseOrderWorkspaceView(
        await this.purchaseOrderCommitmentService.getWorkspace(id, actor),
      );
    }
    // BUG-239: identical to GET /purchase-orders/:id/workspace for the same principal.
    return purchaseOrderWorkspaceView(
      await this.purchaseOrderCommitmentService.getWorkspace(id, actor),
      actor,
    );
  }

  @Get('shipments')
  @AllowServicePrincipal()
  @RequirePermissions('shipment.read')
  async listShipments(
    @Query('q') q?: string,
    @Query('direction') directionRaw?: string,
    @Query('companyId') companyId?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const direction = this.parseDirection(directionRaw);
    const items = await this.logisticsService.listShipments(q, direction, companyId, actor);
    if (actor?.principalType === 'service') {
      // The list also filters on the supplier: keep only this company's own orders.
      const companyOrderNos = companyId
        ? (await this.salesOrdersService.listSalesOrders(undefined, undefined, companyId)).map((order) => order.orderNo)
        : null;
      return paginateArray(
        items
          .filter((item) => serviceShipmentMatches(item, q, companyOrderNos))
          .map(serviceShipmentView),
        offset,
        limit,
      );
    }
    return paginateArray(items, offset, limit);
  }

  @Get('shipments/:id')
  @AllowServicePrincipal()
  @RequirePermissions('shipment.read')
  async getShipment(@Param('id') id: string, @CurrentUser() actor?: AuthUser) {
    const workspace = await this.logisticsService.getShipmentWorkspace(id, actor);
    return actor?.principalType === 'service'
      ? { ...workspace, shipment: serviceShipmentView(workspace.shipment) }
      : workspace;
  }

  @Get('balances')
  @RequirePermissions('balances.read')
  getBalances(
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    return this.balancesService.getBalancesWorkspace(
      parsePaginationParams(limitRaw, offsetRaw),
    );
  }

  @Get('management/dashboard')
  @RequirePermissions('dashboard.read')
  getManagementDashboard() {
    return this.reportsService.getDashboardWidgets();
  }

  private rejectExecutorFields(raw: Record<string, unknown>): void {
    const forbidden = ['executorType', 'executorId', 'executorName'].filter(
      (field) => raw?.[field] !== undefined,
    );
    if (forbidden.length > 0) {
      throw new BadRequestException({
        code: 'AI_IDENTITY_IMPERSONATION_FORBIDDEN',
        message:
          'MCP/public API task changes cannot assign or impersonate an AI executor',
        fields: forbidden,
      });
    }
  }

  private normalizeTaskUpdate(
    raw: Record<string, unknown>,
  ): PublicTaskUpdateRequest {
    this.rejectExecutorFields(raw);

    const allowed = new Set([
      'correctiveAction',
      'assigneeId',
      'status',
      'priority',
      'dueDate',
      'notes',
      'nextAction',
      'waitingPartyType',
      'waitingPartyId',
      'waitingPartyName',
      'waitingReason',
      'exceptionReason',
      'staleAt',
    ]);
    const body = Object.fromEntries(
      Object.entries(raw).filter(([key]) => allowed.has(key)),
    ) as PublicTaskUpdateRequest;
    if (Object.keys(body).length === 0) {
      throw new BadRequestException({
        code: 'TASK_UPDATE_EMPTY',
        message: 'At least one supported task field is required',
      });
    }
    return body;
  }

  private normalizeExplicitQuotationCreate(
    raw: PublicCreateQuotationRequest,
  ): PublicCreateQuotationRequest {
    if (Object.hasOwn(raw, 'copyRfqLines')) throw new BadRequestException({
      code: 'QUOTATION_EXPLICIT_PRICE_REQUIRED',
      message: 'Public quotation creation requires explicit selling prices or a sourced total.',
    });
    const linkedRfqId = normalizeLinkedRfqId(raw.linkedRfqId);
    const requesterCompanyName = raw.requesterCompanyName?.trim();
    const currencyCode = raw.currencyCode?.trim().toUpperCase();
    if (!requesterCompanyName) {
      throw new BadRequestException({
        code: 'QUOTATION_CUSTOMER_REQUIRED',
        message: 'requesterCompanyName is required',
      });
    }
    if (!currencyCode || !/^[A-Z]{3}$/.test(currencyCode)) {
      throw new BadRequestException({
        code: 'QUOTATION_CURRENCY_REQUIRED',
        message: 'currencyCode must be a three-letter ISO currency code',
      });
    }

    const lines = raw.lines?.map((line, index) => {
      const requestedText = line.requestedText?.trim();
      if (line.quantity != null && (!Number.isFinite(line.quantity) || line.quantity <= 0)) {
        throw new BadRequestException({ code: 'QUOTATION_QUANTITY_INVALID', message: 'Supplied quantity must be positive and finite', lineIndex: index });
      }
      if (
        !requestedText ||
        !Number.isFinite(line.unitPrice) ||
        line.unitPrice <= 0
      ) {
        throw new BadRequestException({
          code: 'QUOTATION_EXPLICIT_PRICE_REQUIRED',
          message:
            'Every quotation line must include requestedText and a positive explicit unitPrice. Toplegen will not estimate a customer price.',
          lineIndex: index,
        });
      }
      return {
        requestedText,
        quantity: line.quantity ?? null,
        unitPrice: line.unitPrice,
        ...(line.uom?.trim() ? { uom: line.uom.trim() } : {}),
        ...(line.productName !== undefined
          ? { productName: line.productName?.trim() || null }
          : {}),
      };
    });
    const totalAmount = Number(raw.totalAmount ?? 0);
    if (
      (!lines || lines.length === 0) &&
      (!Number.isFinite(totalAmount) || totalAmount <= 0)
    ) {
      throw new BadRequestException({
        code: 'QUOTATION_EXPLICIT_PRICE_REQUIRED',
        message:
          'Provide explicitly priced lines or a positive totalAmount. Toplegen will not estimate a customer price.',
      });
    }

    return {
      requesterCompanyName,
      currencyCode,
      ...(linkedRfqId !== undefined ? { linkedRfqId } : {}),
      ...(raw.requesterCompanyId?.trim()
        ? { requesterCompanyId: raw.requesterCompanyId.trim() }
        : {}),
      ...(raw.responsibleUser?.trim()
        ? { responsibleUser: raw.responsibleUser.trim() }
        : {}),
      ...(raw.validUntil?.trim() ? { validUntil: raw.validUntil.trim() } : {}),
      ...(raw.notes?.trim() ? { notes: raw.notes.trim() } : {}),
      ...(raw.incoterm?.trim() ? { incoterm: raw.incoterm.trim() } : {}),
      ...(raw.paymentTerms?.trim()
        ? { paymentTerms: raw.paymentTerms.trim() }
        : {}),
      ...(lines && lines.length > 0 ? { lines } : { totalAmount }),
    };
  }

  private parseDirection(
    value: string | undefined,
  ): 'incoming' | 'outgoing' | undefined {
    if (value === undefined || value === '') return undefined;
    if (value === 'incoming' || value === 'outgoing') return value;
    throw new BadRequestException('direction must be incoming or outgoing');
  }

  private async runIdempotent<T extends object>(
    actor: AuthUser,
    idempotencyKey: string | undefined,
    method: string,
    path: string,
    requestBody: unknown,
    fn: () => Promise<T>,
  ): Promise<T & { idempotentReplay?: boolean }> {
    const key = this.requireIdempotencyKey(idempotencyKey);
    const result = await this.idempotencyService.run<T>(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key,
        method,
        path,
        requestBody,
      },
      fn,
    );
    return result.replayed
      ? { ...result.response, idempotentReplay: true }
      : result.response;
  }

  private requireIdempotencyKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for operational mutations',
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
