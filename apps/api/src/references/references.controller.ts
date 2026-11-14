import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { ReferencesService } from './references.service';
import type {
  UpsertReferenceCategoryRequest,
  UpsertReferenceCurrencyRequest,
  UpsertReferenceValueRequest,
} from './references.types';

@Controller('reference-data')
@UseGuards(AuthGuard, PermissionsGuard)
export class ReferencesController {
  constructor(private readonly referencesService: ReferencesService) {}

  @Get('bootstrap')
  @RequirePermissions('dashboard.read')
  getBootstrap() {
    return this.referencesService.getBootstrap();
  }

  @Get('workspace')
  @RequirePermissions('settings.read')
  getWorkspace() {
    return this.referencesService.getWorkspace();
  }

  @Post('currencies')
  @RequirePermissions('settings.read')
  upsertCurrency(
    @Body() body: UpsertReferenceCurrencyRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.referencesService.upsertCurrency(body, actor);
  }

  @Post('units-of-measure')
  @RequirePermissions('settings.read')
  upsertUnitOfMeasure(
    @Body() body: UpsertReferenceValueRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.referencesService.upsertUnitOfMeasure(body, actor);
  }

  @Post('brands')
  @RequirePermissions('settings.read')
  upsertBrand(
    @Body() body: UpsertReferenceValueRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.referencesService.upsertBrand(body, actor);
  }

  @Post('manufacturers')
  @RequirePermissions('settings.read')
  upsertManufacturer(
    @Body() body: UpsertReferenceValueRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.referencesService.upsertManufacturer(body, actor);
  }

  @Post('categories')
  @RequirePermissions('settings.read')
  upsertCategory(
    @Body() body: UpsertReferenceCategoryRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.referencesService.upsertCategory(body, actor);
  }
}
