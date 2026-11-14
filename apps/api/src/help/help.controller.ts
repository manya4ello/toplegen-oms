import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { HelpService } from './help.service';
import type { EntityContext, HelpAskRequest } from './help.types';

@Controller('help')
@UseGuards(AuthGuard)
export class HelpController {
  constructor(private readonly helpService: HelpService) {}

  @Post('ask')
  @Throttle({ default: { limit: 20, ttl: 600_000 } }) // 20 requests per 10 minutes per user
  ask(@Body() body: HelpAskRequest, @CurrentUser() actor: AuthUser) {
    // Pass the full actor so the service can default-deny entity lookups the
    // user lacks module read permission for (BUG-143).
    return this.helpService.ask(body, actor);
  }

  @Post('entity-summary')
  @Throttle({ default: { limit: 20, ttl: 600_000 } })
  entitySummary(
    @Body() body: { entityContext: EntityContext; lang?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.helpService.summarizeEntity(
      body.entityContext,
      body.lang ?? 'ru',
      actor.tenantId ?? 'default',
      actor.permissions ?? [], // BUG-143: gate by module read permission
    );
  }

  @Get('status')
  status() {
    return this.helpService.getStatus();
  }
}
