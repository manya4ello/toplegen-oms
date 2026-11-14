import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { EmailOAuthService } from './oauth/email-oauth.service';
import { EmailConnectionService } from './email-connection.service';
import type {
  EmailOAuthCallbackInput,
  EmailOAuthInitiateInput,
  EmailOAuthProviderName,
} from './oauth/email-oauth.types';

@Controller('email')
@UseGuards(AuthGuard, PermissionsGuard)
export class EmailController {
  constructor(
    private readonly emailOAuth: EmailOAuthService,
    private readonly emailConnections: EmailConnectionService,
  ) {}

  @Get('connectors')
  listConnectors(@CurrentUser() actor: AuthUser) {
    return this.emailConnections.listConnectors(actor);
  }

  @Post('connectors/:connectorId/grants')
  setConnectorGrant(
    @Param('connectorId') connectorId: string,
    @Body() body: unknown,
    @CurrentUser() actor: AuthUser,
  ) {
    const input = assertGrantInput(body);
    return this.emailConnections.setGrant(actor, connectorId, input);
  }

  @Post('connectors/:connectorId/history')
  requestHistorySync(
    @Param('connectorId') connectorId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.emailConnections.requestHistorySync(actor, connectorId);
  }

  @Delete('connectors/:connectorId')
  disconnectConnector(
    @Param('connectorId') connectorId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.emailConnections.disconnectConnector(actor, connectorId);
  }

  @Post('connectors/:connectorId/revocation-ack')
  acknowledgeProviderRevocation(
    @Param('connectorId') connectorId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.emailConnections.acknowledgeProviderRevocation(
      actor,
      connectorId,
    );
  }

  @Post('oauth/initiate')
  initiateOAuth(
    @Body() body: EmailOAuthInitiateInput,
    @CurrentUser() actor: AuthUser,
    @Req() request: AuthenticatedRequest,
  ) {
    assertBodyKeys(body, [
      'provider',
      'ownership',
      'returnContext',
      'capability',
      'targetConnectorId',
      'targetMailbox',
    ]);
    return this.emailOAuth.initiate(body, actor, request.authContext);
  }

  @Get('oauth/providers')
  oauthProviders() {
    return { items: this.emailOAuth.providerAvailability() };
  }

  @Get('oauth/authorizations')
  pendingOAuth(@CurrentUser() actor: AuthUser) {
    return this.emailOAuth.listPending(actor).then((items) => ({ items }));
  }

  @Delete('oauth/authorizations/:authorizationId')
  cancelOAuth(
    @Param('authorizationId') authorizationId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.emailOAuth.cancelPending(actor, authorizationId);
  }

  @Post('oauth/callback/:provider')
  completeOAuth(
    @Param('provider') provider: EmailOAuthProviderName,
    @Body() body: EmailOAuthCallbackInput,
    @CurrentUser() actor: AuthUser,
    @Req() request: AuthenticatedRequest,
  ) {
    assertBodyKeys(body, ['state', 'correlation', 'code', 'error']);
    return this.emailOAuth.complete(provider, body, actor, request.authContext);
  }
}

function assertGrantInput(body: unknown) {
  assertBodyKeys(body, [
    'subject',
    'canRead',
    'canSend',
    'canManage',
    'isActive',
    'expectedVersion',
  ]);
  const subject = body.subject;
  assertBodyKeys(subject, ['userId', 'roleCode']);
  const booleanKeys = ['canRead', 'canSend', 'canManage'] as const;
  if (
    booleanKeys.some((key) => typeof body[key] !== 'boolean') ||
    (body.isActive !== undefined && typeof body.isActive !== 'boolean') ||
    (body.expectedVersion !== undefined &&
      (typeof body.expectedVersion !== 'number' ||
        !Number.isInteger(body.expectedVersion) ||
        body.expectedVersion < 0)) ||
    (typeof subject.userId === 'string') ===
      (typeof subject.roleCode === 'string')
  ) {
    throw new BadRequestException({
      code: 'EMAIL_CONNECTOR_GRANT_INVALID',
      message: 'Mailbox grant request is invalid',
    });
  }
  return {
    subject:
      typeof subject.userId === 'string'
        ? { userId: subject.userId }
        : { roleCode: subject.roleCode as string },
    canRead: body.canRead as boolean,
    canSend: body.canSend as boolean,
    canManage: body.canManage as boolean,
    ...(typeof body.isActive === 'boolean' ? { isActive: body.isActive } : {}),
    ...(typeof body.expectedVersion === 'number'
      ? { expectedVersion: body.expectedVersion }
      : {}),
  };
}

function assertBodyKeys(
  body: unknown,
  allowedKeys: readonly string[],
): asserts body is Record<string, unknown> {
  if (
    !body ||
    Array.isArray(body) ||
    typeof body !== 'object' ||
    Object.keys(body).some((key) => !allowedKeys.includes(key))
  ) {
    throw new BadRequestException({
      code: 'EMAIL_OAUTH_REQUEST_INVALID',
      message: 'Mailbox authorization request is invalid',
    });
  }
}
