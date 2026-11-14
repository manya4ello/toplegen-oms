import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { AuthUser } from '../auth/auth.types';
import { AuthService } from '../auth/auth.service';
import type { UpdateRolePermissionsRequest } from './users.types';

@Controller('roles')
export class RolesController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.read')
  listRoles() {
    return { items: this.authService.listRoles() };
  }

  @Get(':code/workspace')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.read')
  getRoleWorkspace(@Param('code') roleCode: string) {
    return this.authService.getRoleWorkspace(roleCode);
  }

  @Post(':code/permissions')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  updateRolePermissions(
    @Param('code') roleCode: string,
    @Body() body: UpdateRolePermissionsRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.authService.updateRolePermissions(roleCode, body, actor);
  }
}
