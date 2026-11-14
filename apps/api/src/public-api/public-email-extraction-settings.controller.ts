import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';

@Controller('api/v1/settings/email-extraction')
@UseGuards(AuthGuard, PermissionsGuard)
export class PublicEmailExtractionSettingsController {
  constructor(private readonly settings: EmailExtractionSettingsService) {}

  @Get()
  @RequirePermissions('settings.read')
  getPolicy(@CurrentUser() actor: AuthUser) {
    return this.settings.getPolicy(actor);
  }

  @Patch()
  @RequirePermissions('settings.manage')
  updatePolicy(@Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.settings.updatePolicy(body, actor);
  }
}
