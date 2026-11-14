import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PricingService } from './pricing.service';
import type {
  CalculatePriceRequest,
  CreatePricingRuleRequest,
  UpdatePricingRuleRequest,
} from './pricing.types';

@Controller('pricing')
@UseGuards(AuthGuard, PermissionsGuard)
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  @Get('rules')
  @RequirePermissions('pricing.manage')
  getRulesWorkspace() {
    return this.pricingService.getRulesWorkspace();
  }

  @Post('rules')
  @RequirePermissions('pricing.manage')
  createRule(
    @Body() body: CreatePricingRuleRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.pricingService.createRule(body, actor.login);
  }

  @Patch('rules/:id')
  @RequirePermissions('pricing.manage')
  updateRule(
    @Param('id') id: string,
    @Body() body: UpdatePricingRuleRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.pricingService.updateRule(id, body, actor.login);
  }

  @Delete('rules/:id')
  @RequirePermissions('pricing.manage')
  deactivateRule(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.pricingService.deactivateRule(id, actor.login);
  }

  @Post('calculate')
  @RequirePermissions('quotation.read')
  calculatePrice(@Body() body: CalculatePriceRequest) {
    return this.pricingService.getPricingForLine(
      body.costPrice,
      body.manufacturerName,
      body.categoryName,
      body.clientCompanyId,
    );
  }
}
