import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { SkipTenantGuard } from '../common/tenant.guard';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard';
import { CurrentUser } from './current-user.decorator';
import type { AuthUser } from './auth.types';
import { McpOAuthService } from './mcp-oauth.service';
import type {
  McpAuthorizationDecisionInput,
  McpAuthorizationInput,
  McpClientRegistrationInput,
  McpRevocationInput,
  McpTokenInput,
} from './mcp-oauth.types';

@Controller()
@SkipTenantGuard()
export class McpOAuthController {
  constructor(private readonly oauth: McpOAuthService) {}

  @Get('.well-known/oauth-protected-resource')
  protectedResourceRoot() {
    return this.oauth.protectedResourceMetadata();
  }

  @Get('.well-known/oauth-protected-resource/mcp')
  protectedResourceMcp() {
    return this.oauth.protectedResourceMetadata();
  }

  @Get('.well-known/oauth-authorization-server')
  authorizationServer() {
    return this.oauth.authorizationServerMetadata();
  }

  @Post('oauth/register')
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  register(@Body() body: McpClientRegistrationInput) {
    return this.oauth.registerClient(body);
  }

  @Post('oauth/token')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  token(@Body() body: McpTokenInput) {
    return this.oauth.exchangeToken(body);
  }

  @Post('oauth/revoke')
  @HttpCode(200)
  revoke(@Body() body: McpRevocationInput) {
    return this.oauth.revokeToken(body);
  }

  @Get('oauth/authorize/request')
  @UseGuards(AuthGuard)
  describe(@Query() query: McpAuthorizationInput) {
    return this.oauth.describeAuthorization(query);
  }

  @Post('oauth/authorize/decision')
  @UseGuards(AuthGuard)
  decide(
    @CurrentUser() actor: AuthUser,
    @Body() body: McpAuthorizationDecisionInput,
    @Req() request: AuthenticatedRequest,
  ) {
    // Consent is a person's decision on the consent screen. A personal or MCP
    // token must not approve a new grant for itself (#33), exactly as it may
    // not issue another API token (API_TOKEN_CHAINING_FORBIDDEN).
    if (request.authContext?.source !== 'session') {
      throw new ForbiddenException({
        message: 'Only a browser session can approve or deny an AI connection',
        code: 'OAUTH_CONSENT_REQUIRES_SESSION',
      });
    }
    return this.oauth.decideAuthorization(actor, body, request.authContext);
  }

  @Get('oauth/connections')
  @UseGuards(AuthGuard)
  list(@CurrentUser() actor: AuthUser) {
    return this.oauth.listConnections(actor);
  }

  @Delete('oauth/connections/:id')
  @UseGuards(AuthGuard)
  disconnect(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    return this.oauth.revokeConnection(actor, id);
  }
}
