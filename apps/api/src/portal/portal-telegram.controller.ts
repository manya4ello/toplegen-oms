import { Body, Controller, Delete, ForbiddenException, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PortalAuthGuard } from './portal-auth.guard';
import type { PortalRequest } from './portal-auth.guard';
import { PortalTelegramLinkService } from './portal-telegram-link.service';
import { MessengerService } from '../messenger/messenger.service';
import { TenantContextService } from '../common/tenant-context.service';

@Controller('portal/telegram')
@UseGuards(PortalAuthGuard)
export class PortalTelegramController {
  constructor(private readonly links: PortalTelegramLinkService) {}
  private principal(request: PortalRequest) {
    if (request.portalAuthContext?.source !== 'portal_session' || !request.portalUser) throw new ForbiddenException('Portal session required');
    return request.portalUser;
  }
  @Get() status(@Req() request: PortalRequest) { return this.links.status(this.principal(request)); }
  @Post('start') @Throttle({ default: { limit: 5, ttl: 60000 } })
  start(@Req() request: PortalRequest) { return this.links.start(this.principal(request)); }
  @Post('confirm') confirm(@Req() request: PortalRequest, @Body() body: { challengeId?: unknown; candidateVersion?: unknown }) {
    const p = this.principal(request);
    if (typeof body?.challengeId !== 'string' || typeof body?.candidateVersion !== 'number') throw new ForbiddenException('Exact candidate required');
    return this.links.confirm(p, body.challengeId, body.candidateVersion);
  }
  @Delete() disconnect(@Req() request: PortalRequest) { return this.links.disconnect(this.principal(request)); }
}

@Controller('messenger/webhook/telegram')
export class PortalTelegramWebhookController {
  constructor(private readonly links: PortalTelegramLinkService, private readonly messenger: MessengerService, private readonly context: TenantContextService) {}
  @Post(':bindingId') @HttpCode(200)
  async receive(@Param('bindingId') id: string, @Headers('x-telegram-bot-api-secret-token') secret: string | undefined, @Body() body: unknown) {
    const result = await this.links.candidate(id, secret, body);
    if (!result.handled) await this.context.run(result.ready.binding.tenantId, () => this.messenger.processIncomingWebhook('telegram', body, { adapter: result.ready.adapter, tenantId: result.ready.binding.tenantId, connectorId: result.ready.connectorId, bindingId: result.ready.binding.id, generation: result.ready.binding.generation }));
    return { ok: true };
  }
}
