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
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { NotificationsService } from './notifications.service';
import type { CreateRuleInput } from './notifications.types';

@Controller('notifications')
@UseGuards(AuthGuard, PermissionsGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('rules')
  @RequirePermissions('settings.read')
  async getRules() {
    return { items: await this.notificationsService.getRules() };
  }

  @Post('rules')
  @RequirePermissions('settings.manage')
  createRule(@Body() body: CreateRuleInput, @CurrentUser() actor: AuthUser) {
    return this.notificationsService.createRule(body, actor);
  }

  @Patch('rules/:id')
  @RequirePermissions('settings.manage')
  updateRule(
    @Param('id') id: string,
    @Body() body: Partial<CreateRuleInput>,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.notificationsService.updateRule(id, body, actor);
  }

  @Delete('rules/:id')
  @RequirePermissions('settings.manage')
  deactivateRule(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.notificationsService.deactivateRule(id, actor);
  }
}
