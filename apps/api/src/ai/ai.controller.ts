import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { ActionRegistryService } from './action-registry.service';
import { AiSuggestService } from './ai-suggest.service';
import type { SuggestActionRequest } from './ai-action.types';
import type { AuthUser } from '../auth/auth.types';

@Controller('ai')
@UseGuards(AuthGuard, PermissionsGuard)
export class AiController {
  constructor(
    private readonly actionRegistry: ActionRegistryService,
    private readonly aiSuggest: AiSuggestService,
  ) {}

  @Get('actions')
  @RequirePermissions()
  getActions(@CurrentUser() user: AuthUser) {
    return this.actionRegistry.getForUser(user.permissions);
  }

  @Post('suggest')
  @RequirePermissions()
  @Throttle({ default: { limit: 30, ttl: 600_000 } }) // 30 requests per 10 minutes per user
  suggest(@Body() body: SuggestActionRequest, @CurrentUser() user: AuthUser) {
    return this.aiSuggest.suggest(body, user);
  }
}
