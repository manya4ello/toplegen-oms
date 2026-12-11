import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { ReferencesService } from '../references/references.service';

@Controller('api/v1/reference-data')
@UseGuards(AuthGuard, PermissionsGuard)
export class PublicReferenceDataController {
  constructor(private readonly references: ReferencesService) {}

  @Get('currencies')
  @RequirePermissions('dashboard.read')
  async listCurrencies(@CurrentUser() actor: AuthUser) {
    if (!isHumanPrincipal(actor.principalType) || actor.portalCompanyId || actor.portalRole || actor.roles.includes('portal')) {
      throw new ForbiddenException('Currency reference data requires a staff account');
    }
    return { currencies: await this.references.listCurrencies() };
  }
}
