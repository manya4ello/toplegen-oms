import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Logger,
  OnModuleInit,
  Post,
  UseGuards,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { MessengerService } from './messenger.service';

@Controller('messenger')
export class MessengerController implements OnModuleInit {
  private readonly logger = new Logger(MessengerController.name);

  constructor(private readonly messengerService: MessengerService) {}

  onModuleInit() {
    if (!process.env.TELEGRAM_WEBHOOK_SECRET) {
      this.logger.warn(
        'TELEGRAM_WEBHOOK_SECRET is not configured — Telegram webhook will reject all requests',
      );
    }
  }

  @Get('connections')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.read')
  getConnections() {
    return {
      connections: this.messengerService.getConnections(),
      userLinks: this.messengerService.getUserLinks(),
    };
  }

  @Post('connections')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async configureConnection(
    @Body() body: { platform: string; botToken: string },
    @CurrentUser() actor: AuthUser,
  ) {
    const result = await this.messengerService.configureConnection(
      body.platform,
      body.botToken,
      actor,
    );
    return { ok: true, ...result };
  }

  @Post('links')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('settings.manage')
  async linkUser(
    @Body() body: { platform: string; platformUserId: string; systemUserId: string },
    @CurrentUser() actor: AuthUser,
  ) {
    await this.messengerService.linkUser(
      body.platform,
      body.platformUserId,
      body.systemUserId,
      actor,
    );
    return { ok: true };
  }

  @Post('webhook/telegram')
  @HttpCode(200)
  async webhookTelegram(
    @Body() body: unknown,
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
  ) {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!expectedSecret) {
      this.logger.warn('TELEGRAM_WEBHOOK_SECRET not configured — rejecting webhook request');
      return { ok: false };
    }
    if (!sameSecret(secret, expectedSecret)) {
      return { ok: false };
    }

    const result = await this.messengerService.processIncomingWebhook('telegram', body);
    return { ok: result.disposition !== 'rejected', ...result };
  }

}

function sameSecret(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const actualBuffer = Buffer.from(actual, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}
