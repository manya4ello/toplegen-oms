import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import {
  ProtectedSmtpImapService,
  type ProtectedSmtpImapConfig,
} from './protected-smtp-imap.service';

@Controller('email/smtp')
@UseGuards(AuthGuard, PermissionsGuard)
export class SmtpImapController {
  constructor(
    private readonly smtpImapService: ProtectedSmtpImapService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Get('connection')
  async getConnection(
    @CurrentUser() actor: AuthUser,
    @Query('connectorId') connectorId?: string,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    const connection = await this.smtpImapService.getConnection(
      tenantId,
      actor,
      connectorId,
    );
    return { connection };
  }

  @Post('connection')
  async configureConnection(
    @Body() body: ProtectedSmtpImapConfig,
    @CurrentUser() actor: AuthUser,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    const result = await this.smtpImapService.configureConnection(
      body,
      tenantId,
      actor,
    );
    return { ok: true, ...result };
  }

  @Post('test')
  async testConnection(
    @Body() body: ProtectedSmtpImapConfig,
    @CurrentUser() actor: AuthUser,
  ) {
    assertOwnershipPermission(body, actor);
    const result = await this.smtpImapService.testConnection(body);
    return result;
  }

  @Delete('connection')
  async disconnect(
    @CurrentUser() actor: AuthUser,
    @Query('connectorId') connectorId?: string,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    const resolvedConnectorId =
      connectorId ??
      (await this.smtpImapService.getConnection(tenantId, actor))?.connectorId;
    if (!resolvedConnectorId) return { disconnected: false };
    return this.smtpImapService.disconnect(
      tenantId,
      actor,
      resolvedConnectorId,
    );
  }
}

function assertOwnershipPermission(
  body: ProtectedSmtpImapConfig,
  actor: AuthUser,
): void {
  const permission =
    body?.ownership === 'PERSONAL'
      ? 'email.connections.personal.manage'
      : body?.ownership === 'ORGANIZATION'
        ? 'email.connections.organization.manage'
        : null;
  if (!permission || !actor.permissions.includes(permission)) {
    throw new ForbiddenException({
      code: 'SMTP_IMAP_PERMISSION_REQUIRED',
      permission,
      message: 'Mailbox connection permission is required',
    });
  }
}
