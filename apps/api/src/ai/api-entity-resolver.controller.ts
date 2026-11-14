import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { EntityResolverService } from './entity-resolver.service';
import { AllowServicePrincipal } from '../auth/service-principal.decorator';
import type {
  ResolveCompanyRequest,
  ResolveContactRequest,
  ResolvePhoneRequest,
  ResolveProductRequest,
} from './api-entity-resolution.types';

@Controller('api/v1/entities')
@UseGuards(AuthGuard, PermissionsGuard)
export class ApiEntityResolverController {
  constructor(private readonly entityResolver: EntityResolverService) {}

  @Post('resolve/company')
  @HttpCode(200)
  @AllowServicePrincipal()
  @RequirePermissions('companies.read')
  resolveCompany(
    @Body() body: ResolveCompanyRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.entityResolver.resolveCompany(body, actor);
  }

  @Post('resolve/phone')
  @HttpCode(200)
  @AllowServicePrincipal()
  @RequirePermissions('companies.read')
  resolvePhone(
    @Body() body: ResolvePhoneRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.entityResolver.resolvePhone(body, actor);
  }

  @Post('resolve/contact')
  @HttpCode(200)
  @AllowServicePrincipal()
  @RequirePermissions('companies.read')
  resolveContact(
    @Body() body: ResolveContactRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.entityResolver.resolveContact(body, actor);
  }

  @Post('resolve/product')
  @HttpCode(200)
  @AllowServicePrincipal()
  @RequirePermissions('products.read')
  resolveProduct(@Body() body: ResolveProductRequest) {
    return this.entityResolver.resolveProduct(body);
  }
}
