import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type {
  CreateDirectSalesOrderInput,
  SalesOrderLine,
} from './sales-orders.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { SalesOrdersService } from './sales-orders.service';
import type { UpdateSalesOrderNotesRequest } from './sales-order-notes';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { applySort } from '../common/sort';
import { matchesOrderStatus, summarizeOrderWork } from './sales-order-working-state';
import type {
  UpdateDocumentLegalStatusDto,
  UpdateSalesOrderPromisedDateRequest,
} from './sales-orders.types';

const SALES_ORDER_SORT_FIELDS = {
  orderNo: (o: { orderNo: string }) => o.orderNo,
  status: (o: { status: string }) => o.status,
  customer: (o: { customerCompanyName: string }) => o.customerCompanyName,
  customerCompanyName: (o: { customerCompanyName: string }) =>
    o.customerCompanyName,
  amount: (o: { totalAmount: string }) => parseFloat(o.totalAmount) || 0,
  totalAmount: (o: { totalAmount: string }) => parseFloat(o.totalAmount) || 0,
  promisedDate: (o: { promisedDate: string }) => o.promisedDate,
  owner: (o: { responsibleUser: string }) => o.responsibleUser,
  responsibleUser: (o: { responsibleUser: string }) => o.responsibleUser,
};

@Controller('sales-orders')
@UseGuards(AuthGuard, PermissionsGuard)
export class SalesOrdersController {
  constructor(private readonly salesOrdersService: SalesOrdersService) {}

  @Get()
  @RequirePermissions('sales_order.read')
  async listSalesOrders(
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('companyId') companyId?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const allMatching = await this.salesOrdersService.listSalesOrders(
      q,
      undefined,
      companyId,
    );
    const items = allMatching.filter(order => matchesOrderStatus(order, status));
    return { ...paginateArray(
      applySort(items, sort, SALES_ORDER_SORT_FIELDS),
      offset,
      limit,
    ), summary: summarizeOrderWork(allMatching) };
  }

  @Get('my-clients')
  @RequirePermissions('sales_order.read')
  getMyClients(@CurrentUser() actor: AuthUser) {
    const companyId = actor.companyId ?? actor.portalCompanyId ?? '';
    if (!companyId) {
      console.warn(
        '[my-clients] actor has no companyId or portalCompanyId',
        actor.id,
      );
      return { clients: [] };
    }
    return this.salesOrdersService.getMyClientsForDealer(companyId);
  }

  @Get(':id/workspace')
  @RequirePermissions('sales_order.read')
  getSalesOrderWorkspace(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.salesOrdersService.getSalesOrderWorkspace(id, actor);
  }

  @Post()
  @RequirePermissions('sales_order.manage')
  createDirect(
    @Body() body: CreateDirectSalesOrderInput,
    @CurrentUser() actor: AuthUser,
    // BUG-205: required. An unkeyed create cannot be replayed, so a lost
    // response would leave the caller with no safe way to retry.
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.salesOrdersService.createDirect(body, actor, idempotencyKey);
  }

  @Post('from-quotation/:quotationId')
  @RequirePermissions('sales_order.manage')
  createFromQuotation(
    @Param('quotationId') quotationId: string,
    @Body() body: { revisionId: string; revisionNo: number; revisionSnapshotHash: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.salesOrdersService.createFromQuotation(quotationId, actor, undefined, body);
  }

  @Post(':id/confirm')
  @RequirePermissions('sales_order.manage')
  confirmOrder(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.salesOrdersService.confirmOrder(id, actor);
  }

  @Patch(':id/agreed-ship-date')
  @RequirePermissions('sales_order.manage')
  updateAgreedShipDate(
    @Param('id') id: string,
    @Body() body: { agreedShipDate: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.salesOrdersService.updateAgreedShipDate(
      id,
      body.agreedShipDate,
      actor,
    );
  }

  @Post(':id/update-promised-date')
  @RequirePermissions('sales_order.manage')
  updatePromisedDate(
    @Param('id') id: string,
    @Body() body: UpdateSalesOrderPromisedDateRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.salesOrdersService.updatePromisedDate(id, body, actor);
  }

  @Patch(':id/notes')
  @RequirePermissions('sales_order.manage')
  updateNotes(@Param('id') id: string, @Body() body: UpdateSalesOrderNotesRequest, @CurrentUser() actor: AuthUser) {
    return this.salesOrdersService.updateNotes(id, body, actor);
  }

  @Post(':id/cancel')
  @RequirePermissions('sales_order.manage')
  cancelOrder(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.salesOrdersService.cancelOrder(id, actor);
  }

  @Post(':id/in-progress')
  @RequirePermissions('sales_order.manage')
  markInProgress(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.salesOrdersService.markInProgress(id, actor);
  }

  @Post(':id/complete')
  @RequirePermissions('sales_order.manage')
  markCompleted(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.salesOrdersService.markCompleted(id, actor);
  }

  @Post(':id/approve-price-change')
  @RequirePermissions('sales_order.approve')
  approvePriceChange(
    @Param('id') id: string,
    @Body() body: { newLinesJson?: SalesOrderLine[] },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.salesOrdersService.approvePriceChange(
      id,
      actor.displayName,
      body.newLinesJson,
    );
  }

  @Patch(':id/document-status')
  @RequirePermissions('sales_order.manage')
  updateDocumentLegalStatus(
    @Param('id') id: string,
    @Body() body: UpdateDocumentLegalStatusDto,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.salesOrdersService.updateDocumentLegalStatus(id, body, actor);
  }
}
