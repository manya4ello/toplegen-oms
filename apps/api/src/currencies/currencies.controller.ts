import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { CurrenciesService } from './currencies.service';
import type { SetManualRateRequest } from './currencies.types';

@Controller('currencies')
@UseGuards(AuthGuard, PermissionsGuard)
export class CurrenciesController {
  constructor(private readonly currenciesService: CurrenciesService) {}

  @Get('rates')
  @RequirePermissions('settings.read')
  getLatestRates() {
    return this.currenciesService.getLatestRates();
  }

  @Get('rates/history')
  @RequirePermissions('settings.read')
  async getRateForDate(
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('date') date: string,
  ) {
    const rate = await this.currenciesService.getWorkspaceRateForDate(from, to, date);
    return { from, to, date, rate: rate ?? null };
  }

  @Post('rates/manual')
  @RequirePermissions('settings.manage')
  setManualRate(
    @Body() body: SetManualRateRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.currenciesService.setManualRate(body, actor);
  }

  @Post('rates/fetch')
  @RequirePermissions('settings.manage')
  async fetchBankOfIsrael() {
    const result = await this.currenciesService.fetchBankOfIsrael();
    const rates = await this.currenciesService.getLatestRates();
    return {
      persisted: result.persisted,
      warnings: result.warnings,
      rates,
    };
  }
}
