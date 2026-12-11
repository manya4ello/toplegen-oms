import { UseInterceptors } from '@nestjs/common';
import { SupplierTierVisibilityInterceptor } from '../auth/supplier-tier-visibility';
import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { InboxSupplierOfferWorkflowService } from '../inbox/inbox-supplier-offer-workflow.service';
import { manualSupplierResponseSchema } from './supplier-response-contract';

@Controller('api/v1/supplier-inquiries')
@UseGuards(AuthGuard, PermissionsGuard)
@UseInterceptors(SupplierTierVisibilityInterceptor)
export class PublicSupplierResponseController {
  constructor(private readonly offers: InboxSupplierOfferWorkflowService) {}

  @Post(':id/manual-responses')
  @RequirePermissions('inbox.write', 'purchase_order.write', 'tasks.write')
  capture(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    const parsed = manualSupplierResponseSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.offers.createManualResponse(id, parsed.data, actor, key);
  }
}
