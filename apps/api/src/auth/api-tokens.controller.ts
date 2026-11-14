import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { AllowServicePrincipal } from './service-principal.decorator';
import { AuthService } from './auth.service';
import { CurrentUser } from './current-user.decorator';
import type { AuthenticatedRequest } from './auth.guard';
import type { AuthUser } from './auth.types';
import type { CreateApiTokenRequest } from './api-token.types';

@Controller('api/v1/tokens')
@UseGuards(AuthGuard)
export class ApiTokensController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  @AllowServicePrincipal()
  list(@CurrentUser() actor: AuthUser) {
    return this.authService.listApiTokens(actor);
  }

  @Post()
  @HttpCode(200)
  create(
    @CurrentUser() actor: AuthUser,
    @Body() body: CreateApiTokenRequest,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireSessionAuth(request);
    return this.authService.createApiToken(actor, body, actor, request.authContext);
  }

  @Post(':id/rotate')
  @HttpCode(200)
  rotate(
    @CurrentUser() actor: AuthUser,
    @Param('id') tokenId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireSessionAuth(request);
    return this.authService.rotateApiToken(actor, tokenId, actor, request.authContext);
  }

  @Delete(':id')
  revoke(
    @CurrentUser() actor: AuthUser,
    @Param('id') tokenId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    this.requireSessionAuth(request);
    return this.authService.revokeApiToken(actor, tokenId);
  }

  private requireSessionAuth(request: AuthenticatedRequest): void {
    if (request.authContext?.source !== 'session') {
      throw new ForbiddenException({
        message: 'Only a browser session can create, rotate, or revoke API tokens',
        code: 'API_TOKEN_CHAINING_FORBIDDEN',
      });
    }
  }
}
