import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { ClaimsService } from './claims.service';
import { parsePaginationParams } from '../common/pagination';
import { IdempotencyService } from '../common/idempotency.service';
import { applySort } from '../common/sort';
import type {
  CloseClaimRequest,
  CreateClaimRequest,
  ReceiveClaimRequest,
  ReviewClaimRequest,
  ResolveClaimRequest,
} from './claims.types';

const CLAIM_SORT_FIELDS = {
  claimNo: (c: { claimNo: string }) => c.claimNo,
  status: (c: { status: string }) => c.status,
  type: (c: { claimType: string }) => c.claimType,
  claimType: (c: { claimType: string }) => c.claimType,
  cause: (c: { causeType: string }) => c.causeType,
  causeType: (c: { causeType: string }) => c.causeType,
  company: (c: { clientCompanyName: string }) => c.clientCompanyName,
  clientCompanyName: (c: { clientCompanyName: string }) => c.clientCompanyName,
  amount: (c: { claimAmount: string | null }) =>
    c.claimAmount ? parseFloat(c.claimAmount) || 0 : 0,
  due: (c: { dueAt: string | null }) => c.dueAt,
  dueAt: (c: { dueAt: string | null }) => c.dueAt,
  createdAt: (c: { createdAt: string }) => c.createdAt,
  owner: (c: { responsibleUser: string }) => c.responsibleUser,
  responsibleUser: (c: { responsibleUser: string }) => c.responsibleUser,
};

@Controller('claims')
@UseGuards(AuthGuard, PermissionsGuard)
export class ClaimsController {
  constructor(
    private readonly claimsService: ClaimsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  private async runStatusAction<T>(
    id: string, action: 'review' | 'resolve' | 'close' | 'receipts', body: unknown,
    actor: AuthUser, key: string | undefined, run: () => Promise<T>,
  ): Promise<T> {
    const result = await this.idempotencyService.run({
      tenantId: actor.tenantId,
      userId: actor.id,
      key,
      method: 'POST',
      path: `/claims/${id}/${action}`,
      requestBody: body,
    }, run);
    return result.response;
  }

  @Get()
  @RequirePermissions('claim.read')
  async getClaimsWorkspace(
    @Query('q') q?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const workspace = await this.claimsService.getClaimsWorkspace(q);
    const sorted = applySort(workspace.items, sort, CLAIM_SORT_FIELDS);
    return {
      ...workspace,
      items: sorted.slice(offset, offset + limit),
      total: sorted.length,
      limit,
      offset,
    };
  }

  @Get(':id/workspace')
  @RequirePermissions('claim.read')
  getClaimWorkspace(@Param('id') id: string) {
    return this.claimsService.getClaimWorkspace(id);
  }

  @Post()
  @RequirePermissions('claim.write')
  createClaim(
    @Body() body: CreateClaimRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.claimsService.createClaim(body, actor);
  }

  @Post(':id/review')
  @RequirePermissions('claim.write')
  reviewClaim(
    @Param('id') id: string,
    @Body() body: ReviewClaimRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.runStatusAction(id, 'review', body, actor, key,
      () => this.claimsService.reviewClaim(id, body, actor));
  }

  @Post(':id/resolve')
  @RequirePermissions('claim.write')
  resolveClaim(
    @Param('id') id: string,
    @Body() body: ResolveClaimRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.runStatusAction(id, 'resolve', body, actor, key,
      () => this.claimsService.resolveClaim(id, body, actor));
  }

  @Post(':id/close')
  @RequirePermissions('claim.write')
  closeClaim(
    @Param('id') id: string,
    @Body() body: CloseClaimRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.runStatusAction(id, 'close', body, actor, key,
      () => this.claimsService.closeClaim(id, body, actor));
  }

  @Get(':id/receipt-options')
  @RequirePermissions('claim.write', 'inventory.write')
  getReceiptOptions(@Param('id') id: string) {
    return this.claimsService.getReceiptOptions(id);
  }

  @Post(':id/receipts')
  @RequirePermissions('claim.write', 'inventory.write')
  receiveReturn(
    @Param('id') id: string,
    @Body() body: ReceiveClaimRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    if (!key?.trim()) throw new BadRequestException('Idempotency-Key is required for a physical return');
    return this.runStatusAction(id, 'receipts', body, actor, key,
      () => this.claimsService.receiveReturn(id, body, actor));
  }
}
