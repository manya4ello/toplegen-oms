import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { ApiActionService } from './api-action.service';
import type {
  ConfirmCreateRfqRequest,
  PrepareCreateRfqRequest,
} from './api-action.types';

@Controller('api/v1/actions')
@UseGuards(AuthGuard, PermissionsGuard)
export class ApiActionsController {
  constructor(private readonly apiActions: ApiActionService) {}

  @Post('rfqs/prepare')
  @HttpCode(200)
  @RequirePermissions('rfq.write', 'companies.read')
  prepareCreateRfq(
    @Body() body: PrepareCreateRfqRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.apiActions.prepareCreateRfq(body, actor);
  }

  @Post('rfqs/confirm')
  @HttpCode(200)
  @RequirePermissions('rfq.write', 'companies.read')
  confirmCreateRfq(
    @Body() body: ConfirmCreateRfqRequest,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Req() request?: AuthenticatedRequest,
  ) {
    const source = request?.authContext?.source === 'mcp_oauth' || (
      request?.authContext?.source === 'api_token' &&
      request.authContext.tokenName?.trim().toLowerCase().startsWith('mcp:')
    ) ? 'mcp' : 'offline';
    return this.apiActions.confirmCreateRfq(
      body,
      actor,
      idempotencyKey,
      source,
    );
  }
}
