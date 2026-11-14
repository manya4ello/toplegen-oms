import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { SavedViewsService } from './saved-views.service';
import type {
  CreateSavedViewRequest,
  UpdateSavedViewRequest,
} from './saved-views.types';

/**
 * FEAT-082 — Saved views CRUD.
 * Permission: dashboard.read (every authenticated user can manage their
 * own views; the service layer enforces ownership for edit / delete).
 */
@Controller('saved-views')
@UseGuards(AuthGuard, PermissionsGuard)
export class SavedViewsController {
  constructor(private readonly savedViews: SavedViewsService) {}

  @Get()
  @RequirePermissions('dashboard.read')
  list(
    @Query('entityType') entityType: string,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!entityType) throw new BadRequestException('entityType is required');
    return this.savedViews.list(entityType, actor);
  }

  @Post()
  @RequirePermissions('dashboard.read')
  create(@Body() body: CreateSavedViewRequest, @CurrentUser() actor: AuthUser) {
    if (!body || typeof body !== 'object')
      throw new BadRequestException('Invalid body');
    return this.savedViews.create(body, actor);
  }

  @Patch(':id')
  @RequirePermissions('dashboard.read')
  update(
    @Param('id') id: string,
    @Body() body: UpdateSavedViewRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.savedViews.update(id, body, actor);
  }

  @Delete(':id')
  @RequirePermissions('dashboard.read')
  delete(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.savedViews.delete(id, actor);
  }
}
