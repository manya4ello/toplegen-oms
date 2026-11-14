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
  BadRequestException,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { ReturnsService } from './returns.service';
import type { CreateReturnRequest, ReturnStatus } from './returns.types';

@Controller()
@UseGuards(AuthGuard, PermissionsGuard)
export class ReturnsController {
  constructor(
    private readonly returnsService: ReturnsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get('returns')
  @RequirePermissions('sales_order.read')
  async listReturns(@Query('q') query?: string) {
    return { items: await this.returnsService.listReturns(query) };
  }

  @Get('returns/:id/workspace')
  @RequirePermissions('sales_order.read')
  getReturnWorkspace(@Param('id') id: string) {
    return this.returnsService.getReturnWorkspace(id);
  }

  @Post('returns')
  @RequirePermissions('sales_order.manage')
  async createReturn(
    @Body() body: CreateReturnRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    if (!body.customerCompanyName?.trim()) {
      throw new BadRequestException('Customer company name is required');
    }
    // BUG-150 (Codex follow-up): a client retry after a network drop must not
    // create a second RMA when the first POST actually succeeded. With an
    // Idempotency-Key the retry replays the original response instead.
    const result = await this.idempotency.run(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: idempotencyKey,
        method: 'POST',
        path: '/returns',
        requestBody: body,
      },
      () => this.returnsService.createReturn(body, actor),
    );
    return result.response;
  }

  @Patch('returns/:id/status')
  @RequirePermissions('sales_order.manage')
  updateStatus(
    @Param('id') id: string,
    @Body() body: { status: ReturnStatus; notes?: string },
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    if (!body.status) throw new BadRequestException('Status is required');
    return this.returnsService.updateReturnStatus(
      id,
      body.status,
      actor,
      body.notes,
      operationKey,
    );
  }
}
