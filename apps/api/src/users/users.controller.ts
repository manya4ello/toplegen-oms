import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AuthService } from '../auth/auth.service';
import type {
  AcceptInviteRequest,
  CreateUserRequest,
  InviteUserRequest,
  SetUserActiveRequest,
  UpdateMyProfileRequest,
  UpdateUserRolesRequest,
} from './users.types';

@Controller('users')
export class UsersController {
  constructor(private readonly authService: AuthService) {}

  @Patch('me/profile')
  @UseGuards(AuthGuard)
  updateMyProfile(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateMyProfileRequest,
  ) {
    return this.authService.updateMyProfile(user.id, body);
  }

  @Get('me/workspace')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('dashboard.read')
  getMyWorkspace(@CurrentUser() user: AuthUser) {
    return {
      user,
      workspace: {
        modules: [
          'auth',
          'users',
          'companies',
          'products',
          'inbox',
          'rfq',
          'quotations',
          'sales_orders',
          'procurement',
          'shipments',
          'inventory',
          'balances',
          'alerts',
          'documents',
        ],
        widgets: [
          'items requiring attention',
          'unanswered RFQs',
          'approvals awaiting someone else',
          'shipments in risk state',
        ],
        nextDeliveryTrack:
          'role catalog -> permission administration -> wider audit coverage',
      },
    };
  }

  @Get()
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.read')
  listUsers(@CurrentUser() actor: AuthUser) {
    return { items: this.authService.listUsers(actor.tenantId!) };
  }

  @Get(':id/workspace')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.read')
  getUserWorkspace(@Param('id') userId: string) {
    return this.authService.getUserWorkspace(userId);
  }

  @Post()
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  createUser(@Body() body: CreateUserRequest, @CurrentUser() actor: AuthUser) {
    return this.authService.createUser(body, actor);
  }

  @Post(':id/roles')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  updateUserRoles(
    @Param('id') userId: string,
    @Body() body: UpdateUserRolesRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.authService.updateUserRoles(userId, body, actor);
  }

  @Post(':id/active')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  setUserActive(
    @Param('id') userId: string,
    @Body() body: SetUserActiveRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.authService.setUserActive(userId, body, actor);
  }

  @Post(':id/reset-password')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  resetUserPassword(
    @Param('id') userId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.authService.requestPasswordResetForUser(userId, actor);
  }

  @Post('invite')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  inviteUser(@Body() body: InviteUserRequest, @CurrentUser() actor: AuthUser) {
    return this.authService.inviteUser(body, actor);
  }

  @Get('invite/:token')
  getInviteInfo(@Param('token') token: string) {
    return this.authService.getInviteInfo(token);
  }

  @Post('invite/:token/accept')
  acceptInvite(@Param('token') token: string, @Body() body: AcceptInviteRequest) {
    return this.authService.acceptInvite(token, body);
  }

  @Post(':id/resend-invite')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  resendInvite(@Param('id') userId: string, @CurrentUser() actor: AuthUser) {
    return this.authService.resendInvite(userId, actor);
  }

  @Delete(':id')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('users.manage')
  deleteUser(@Param('id') userId: string, @CurrentUser() actor: AuthUser) {
    return this.authService.deleteUser(userId, actor);
  }
}
