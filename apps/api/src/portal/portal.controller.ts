import type { PortalRevisionRef } from './portal-quotation-access';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  ForbiddenException,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { RequireClientIp, resolveClientIp } from '../security/client-ip';
import { PortalAuthGuard } from './portal-auth.guard';
import { PortalAuthService } from './portal-auth.service';
import { PortalUser } from './portal-user.decorator';
import { PortalService } from './portal.service';
import type { PortalPrincipal } from './portal-auth.service';
import type { CreatePortalRfqInput } from './portal.service';
import { SkipTenantGuard } from '../common/tenant.guard';
import type { PortalRequest } from './portal-auth.guard';
import type { CreatePortalApiTokenRequest } from './portal-api-token.types';
import { PortalIdempotencyService } from './portal-idempotency.service';
import { UTF8_FILE_NAMES } from '../common/upload-safety';

function portalPdf(bytes: Buffer, res: Response): StreamableFile {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return new StreamableFile(bytes, { type: 'application/pdf', disposition: 'attachment; filename="document.pdf"', length: bytes.length });
}

// ── Public auth endpoints (no guard) ─────────────────────────────────────────

@Controller('portal/auth')
@SkipTenantGuard()
export class PortalAuthController {
  constructor(private readonly portalAuth: PortalAuthService) {}

  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequireClientIp()
  login(
    @Body() body: { email: string; password: string; recoveryGrant?: string },
    @Req() req: Request,
  ) {
    const recoveryArgs: [string?] =
      body.recoveryGrant === undefined ? [] : [body.recoveryGrant];
    return this.portalAuth.login(
      body.email ?? '',
      body.password ?? '',
      {
        ip: resolveClientIp(req, true),
        userAgent: req.headers['user-agent'] ?? null,
      },
      ...recoveryArgs,
    );
  }

  @Get('invite/:token')
  getInviteInfo(@Param('token') token: string) {
    return this.portalAuth.getInviteInfo(token);
  }

  @Post('invite/:token/accept')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequireClientIp()
  acceptInvite(
    @Param('token') token: string,
    @Body() body: { password: string },
  ) {
    return this.portalAuth.acceptInvite(token, body.password ?? '');
  }

  @Post('forgot-password')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @RequireClientIp()
  async forgotPassword(@Body() body: { email: string }) {
    await this.portalAuth.requestPasswordReset(body.email ?? '');
    return { ok: true };
  }

  @Post('reset-password')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @RequireClientIp()
  resetPassword(
    @Body()
    body: {
      token: string;
      newPassword: string;
      requestLoginRecovery?: boolean;
    },
  ) {
    return this.portalAuth.resetPassword(
      body.token ?? '',
      body.newPassword ?? '',
      body.requestLoginRecovery === true,
    );
  }
}

// ── Authenticated portal endpoints ────────────────────────────────────────────

@Controller('portal')
@UseGuards(PortalAuthGuard)
export class PortalController {
  constructor(
    private readonly portalService: PortalService,
    private readonly portalAuth: PortalAuthService,
    private readonly portalIdempotency: PortalIdempotencyService,
  ) {}

  @Get('me')
  getMe(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMe(p);
  }

  @Post('switch-tenant')
  async switchTenant(
    @PortalUser() p: PortalPrincipal,
    @Body() body: { tenantId: string },
  ) {
    return this.portalAuth.switchTenant(p, body.tenantId ?? '');
  }

  @Get('tenants')
  getTenants(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getTenantList(p);
  }

  @Get('overview')
  getMyOverview(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyOverview(p);
  }

  @Get('orders')
  getMyOrders(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyOrders(p);
  }

  @Get('orders/:id')
  async getMyOrder(@Param('id') id: string, @PortalUser() p: PortalPrincipal) {
    const result = await this.portalService.getMyOrder(id, p);
    if (!result) throw new NotFoundException('Order not found');
    return result;
  }

  @Get('rfq-units')
  getRfqUnits(@PortalUser() principal: PortalPrincipal) {
    return this.portalService.getRfqUnits(principal);
  }

  @Get('rfqs')
  getMyRfqs(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyRfqs(p);
  }

  @Get('rfqs/:id')
  getMyRfq(@Param('id') id: string, @PortalUser() p: PortalPrincipal) { return this.portalService.getMyRfq(id, p); }

  @Get('trials')
  getMyTrials(@PortalUser() p: PortalPrincipal) { return this.portalService.getMyTrials(p); }

  @Post('rfqs')
  async createRfq(
    @Body() input: CreatePortalRfqInput,
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Req() request?: PortalRequest,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const source = this.captureSource(request);
    const result = await this.portalIdempotency.run(
      {
        tenantId: p.activeTenantId,
        portalUserId: p.portalUserId,
        key: submissionId,
        method: 'POST',
        path: '/portal/rfqs',
        requestBody: input,
      },
      async () => this.portalService.createRfq(input, p, submissionId, source),
    );
    if (result.replayed) {
      return { ...result.response, idempotentReplay: true };
    }
    return result.response;
  }

  private requireIdempotencyKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for portal RFQ creation',
      });
    }
    return key;
  }

  private captureSource(
    request: PortalRequest | undefined,
  ): 'portal' | 'mcp' {
    return request?.portalAuthContext?.source === 'portal_api_token' &&
      request.portalAuthContext.tokenName
        ?.trim()
        .toLowerCase()
        .startsWith('mcp:')
      ? 'mcp'
      : 'portal';
  }

  // BUG-115: attach a file (spec / drawing / photo) to one of the customer's
  // own RFQs. multipart/form-data with a single `file`; the service verifies
  // ownership and enforces the same MIME / size / quota rules as internal uploads.
  @Post('rfqs/:id/attachments')
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  async uploadRfqAttachment(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @PortalUser() p: PortalPrincipal,
  ) {
    return this.portalService.uploadRfqAttachment(id, file, p);
  }

  @Get('shipments')
  getMyShipments(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyShipments(p);
  }

  @Get('shipments/:id')
  async getMyShipment(
    @Param('id') id: string,
    @PortalUser() p: PortalPrincipal,
  ) {
    const result = await this.portalService.getMyShipment(id, p);
    if (!result) throw new NotFoundException('Shipment not found');
    return result;
  }

  @Post('shipments/:id/confirm-delivery')
  async confirmDelivery(
    @Param('id') id: string,
    @Body() body: { notes?: string },
    @PortalUser() p: PortalPrincipal,
  ) {
    return this.portalService.confirmDelivery(id, body.notes ?? '', p);
  }

  @Get('balance')
  getMyBalance(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyBalance(p);
  }

  @Get('documents')
  getMyDocuments(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyDocuments(p);
  }

  @Get('documents/:source/:id/download')
  async downloadDocument(@Param('source') source: string, @Param('id') id: string, @PortalUser() p: PortalPrincipal, @Res({ passthrough: true }) res: Response) {
    const bytes = await this.portalService.getMyDocumentArtifact(source, id, p);
    return portalPdf(bytes, res);
  }

  @Get('quotations')
  getMyQuotations(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyQuotations(p);
  }

  @Get('quotations/:id')
  async getMyQuotation(
    @Param('id') id: string,
    @PortalUser() p: PortalPrincipal,
  ) {
    const result = await this.portalService.getMyQuotation(id, p);
    if (!result) throw new NotFoundException('Quotation not found');
    return result;
  }

  @Post('quotations/:id/accept')
  async acceptQuotation(
    @Param('id') id: string,
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Body() body: { revision?: PortalRevisionRef } = {},
  ) {
    const key = this.requireDecisionIdempotencyKey(idempotencyKey);
    const result = await this.portalIdempotency.run(
      {
        tenantId: p.activeTenantId,
        portalUserId: p.portalUserId,
        key,
        method: 'POST',
        path: `/portal/quotations/${id}/accept`,
        requestBody: body.revision ? { revision: body.revision } : {},
      },
      () => this.portalService.acceptQuotation(id, p, body.revision),
    );
    return result.replayed
      ? { ...result.response, idempotentReplay: true }
      : result.response;
  }

  @Post('quotations/:id/decline')
  async declineQuotation(
    @Param('id') id: string,
    @Body() body: { reason?: string; revision?: PortalRevisionRef },
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireDecisionIdempotencyKey(idempotencyKey);
    const requestBody = { reason: body.reason ?? '', ...(body.revision ? { revision: body.revision } : {}) };
    const result = await this.portalIdempotency.run(
      {
        tenantId: p.activeTenantId,
        portalUserId: p.portalUserId,
        key,
        method: 'POST',
        path: `/portal/quotations/${id}/decline`,
        requestBody,
      },
      () => this.portalService.declineQuotation(id, requestBody.reason, p, body.revision),
    );
    return result.replayed
      ? { ...result.response, idempotentReplay: true }
      : result.response;
  }

  @Post('quotations/:id/discuss')
  async requestDiscussion(
    @Param('id') id: string,
    @Body() body: { message?: string; revision?: PortalRevisionRef },
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = this.requireDecisionIdempotencyKey(idempotencyKey);
    const requestBody = { message: body.message ?? '', ...(body.revision ? { revision: body.revision } : {}) };
    const result = await this.portalIdempotency.run(
      {
        tenantId: p.activeTenantId,
        portalUserId: p.portalUserId,
        key,
        method: 'POST',
        path: `/portal/quotations/${id}/discuss`,
        requestBody,
      },
      () => this.portalService.requestDiscussion(id, requestBody.message, p, body.revision),
    );
    return result.replayed
      ? { ...result.response, idempotentReplay: true }
      : result.response;
  }

  private requireDecisionIdempotencyKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for portal quotation decisions',
      });
    }
    return key;
  }

  @Patch('settings')
  updateSettings(
    @PortalUser() p: PortalPrincipal,
    @Body() body: { lang?: string; telegramChatId?: string | null },
  ) {
    return this.portalService.updateSettings(p, body);
  }

  @Post('settings/password')
  async changePassword(
    @PortalUser() p: PortalPrincipal,
    @Body() body: { currentPassword?: string; newPassword?: string },
  ) {
    await this.portalService.changePassword(
      p,
      body.currentPassword ?? '',
      body.newPassword ?? '',
    );
    return { ok: true };
  }
}

@Controller('portal/api/v1')
@UseGuards(PortalAuthGuard)
export class PortalPublicApiController {
  constructor(
    private readonly portalService: PortalService,
    private readonly portalIdempotency: PortalIdempotencyService,
  ) {}

  @Get('rfqs/:id')
  getMyRfq(@Param('id') id: string, @PortalUser() p: PortalPrincipal) { return this.portalService.getMyRfq(id, p); }

  @Get('trials')
  getMyTrials(@PortalUser() p: PortalPrincipal) { return this.portalService.getMyTrials(p); }

  @Get('documents/:source/:id/download')
  async downloadDocument(@Param('source') source: string, @Param('id') id: string, @PortalUser() p: PortalPrincipal, @Res({ passthrough: true }) res: Response) {
    return portalPdf(await this.portalService.getMyDocumentArtifact(source, id, p), res);
  }

  @Get('me')
  getMe(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMe(p);
  }

  @Get('orders')
  getMyOrders(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyOrders(p);
  }

  @Get('orders/:id')
  async getMyOrder(@Param('id') id: string, @PortalUser() p: PortalPrincipal) {
    const result = await this.portalService.getMyOrder(id, p);
    if (!result) throw new NotFoundException('Order not found');
    return result;
  }

  @Get('rfqs')
  getMyRfqs(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyRfqs(p);
  }

  @Post('rfqs')
  @HttpCode(200)
  async createRfq(
    @Body() input: CreatePortalRfqInput,
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Req() request?: PortalRequest,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const source = this.captureSource(request);
    const result = await this.portalIdempotency.run(
      {
        tenantId: p.activeTenantId,
        portalUserId: p.portalUserId,
        key: submissionId,
        method: 'POST',
        path: '/portal/api/v1/rfqs',
        requestBody: input,
      },
      async () => this.portalService.createRfq(input, p, submissionId, source),
    );
    if (result.replayed) {
      return { ...result.response, idempotentReplay: true };
    }
    return result.response;
  }

  private requireIdempotencyKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for portal RFQ creation',
      });
    }
    return key;
  }

  private captureSource(
    request: PortalRequest | undefined,
  ): 'portal' | 'mcp' {
    return request?.portalAuthContext?.source === 'portal_api_token' &&
      request.portalAuthContext.tokenName
        ?.trim()
        .toLowerCase()
        .startsWith('mcp:')
      ? 'mcp'
      : 'portal';
  }

  @Get('shipments')
  getMyShipments(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyShipments(p);
  }

  @Get('shipments/:id')
  async getMyShipment(
    @Param('id') id: string,
    @PortalUser() p: PortalPrincipal,
  ) {
    const result = await this.portalService.getMyShipment(id, p);
    if (!result) throw new NotFoundException('Shipment not found');
    return result;
  }

  @Get('balance')
  getMyBalance(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyBalance(p);
  }

  @Get('documents')
  getMyDocuments(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyDocuments(p);
  }

  @Get('quotations')
  getMyQuotations(@PortalUser() p: PortalPrincipal) {
    return this.portalService.getMyQuotations(p);
  }

  @Get('quotations/:id')
  async getMyQuotation(
    @Param('id') id: string,
    @PortalUser() p: PortalPrincipal,
  ) {
    const result = await this.portalService.getMyQuotation(id, p);
    if (!result) throw new NotFoundException('Quotation not found');
    return result;
  }

  @Post('quotations/:id/accept')
  @HttpCode(200)
  async acceptQuotation(
    @Param('id') id: string,
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Body() body: { revision?: PortalRevisionRef } = {},
  ) {
    return this.runQuotationDecision(
      id,
      'accept',
      body.revision ? { revision: body.revision } : {},
      p,
      idempotencyKey,
      () => this.portalService.acceptQuotation(id, p, body.revision),
    );
  }

  @Post('quotations/:id/decline')
  @HttpCode(200)
  async declineQuotation(
    @Param('id') id: string,
    @Body() body: { reason?: string; revision?: PortalRevisionRef },
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const requestBody = { reason: body.reason ?? '', ...(body.revision ? { revision: body.revision } : {}) };
    return this.runQuotationDecision(
      id,
      'decline',
      requestBody,
      p,
      idempotencyKey,
      () => this.portalService.declineQuotation(id, requestBody.reason, p, body.revision),
    );
  }

  @Post('quotations/:id/discuss')
  @HttpCode(200)
  async discussQuotation(
    @Param('id') id: string,
    @Body() body: { message?: string; revision?: PortalRevisionRef },
    @PortalUser() p: PortalPrincipal,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const requestBody = { message: body.message ?? '', ...(body.revision ? { revision: body.revision } : {}) };
    return this.runQuotationDecision(
      id,
      'discuss',
      requestBody,
      p,
      idempotencyKey,
      () => this.portalService.requestDiscussion(id, requestBody.message, p, body.revision),
    );
  }

  private async runQuotationDecision<T extends Record<string, unknown>>(
    id: string,
    action: 'accept' | 'decline' | 'discuss',
    requestBody: Record<string, unknown>,
    p: PortalPrincipal,
    idempotencyKey: string | undefined,
    execute: () => Promise<T>,
  ): Promise<T & { idempotentReplay?: true }> {
    const key = idempotencyKey?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for portal quotation decisions',
      });
    }
    const result = await this.portalIdempotency.run(
      {
        tenantId: p.activeTenantId,
        portalUserId: p.portalUserId,
        key,
        method: 'POST',
        path: `/portal/api/v1/quotations/${id}/${action}`,
        requestBody,
      },
      execute,
    );
    return result.replayed
      ? { ...result.response, idempotentReplay: true }
      : result.response;
  }
}

// ── Tenant-side: invite management (uses internal AuthGuard) ──────────────────
// Note: mounted separately in CompaniesController / InboxController where needed.
// This controller handles the invite creation for use from the API proxy.

import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';

@Controller('portal/invites')
@UseGuards(AuthGuard, PermissionsGuard)
export class PortalInviteController {
  constructor(
    private readonly portalAuth: PortalAuthService,
    private readonly tenantContext: TenantContextService,
  ) {}

  @Post()
  @RequirePermissions('companies.write')
  async createInvite(
    @Body()
    body: {
      companyId: string;
      companyName: string;
      email: string;
      name: string;
      canPlaceOrders?: boolean;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    const email = (body.email ?? '').trim();
    const name = (body.name ?? '').trim();
    if (!email) throw new BadRequestException('Email is required');
    if (!name) throw new BadRequestException('Contact name is required');
    if (!body.companyId) throw new BadRequestException('Company is required');

    // Use actor's tenantId first, fall back to tenant context
    const tenantId = actor.tenantId || this.tenantContext.getTenantId();
    if (!tenantId)
      throw new BadRequestException(
        'Cannot send portal invites without a tenant context',
      );

    const baseUrl = process.env.PORTAL_URL ?? 'https://portal.toplegen.com';
    try {
      return await this.portalAuth.createInvite(
        tenantId,
        body.companyId,
        body.companyName ?? '',
        email,
        name,
        body.canPlaceOrders ?? false,
        baseUrl,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: `Failed to create invite: ${msg}` };
    }
  }
}

@Controller('portal/api/v1/tokens')
@UseGuards(PortalAuthGuard)
export class PortalApiTokensController {
  constructor(private readonly portalAuth: PortalAuthService) {}

  @Get()
  list(@PortalUser() p: PortalPrincipal) {
    return this.portalAuth.listApiTokens(p);
  }

  @Post()
  @HttpCode(200)
  create(
    @PortalUser() p: PortalPrincipal,
    @Body() body: CreatePortalApiTokenRequest,
    @Req() request: PortalRequest,
  ) {
    this.requirePortalSessionAuth(request);
    return this.portalAuth.createApiToken(p, body);
  }

  @Post(':id/rotate')
  @HttpCode(200)
  rotate(
    @PortalUser() p: PortalPrincipal,
    @Param('id') tokenId: string,
    @Req() request: PortalRequest,
  ) {
    this.requirePortalSessionAuth(request);
    return this.portalAuth.rotateApiToken(p, tokenId);
  }

  @Delete(':id')
  revoke(
    @PortalUser() p: PortalPrincipal,
    @Param('id') tokenId: string,
    @Req() request: PortalRequest,
  ) {
    this.requirePortalSessionAuth(request);
    return this.portalAuth.revokeApiToken(p, tokenId);
  }

  private requirePortalSessionAuth(request: PortalRequest): void {
    if (request.portalAuthContext?.source === 'portal_api_token') {
      throw new ForbiddenException({
        message:
          'Portal API tokens cannot create, rotate, or revoke portal API tokens',
        code: 'PORTAL_API_TOKEN_CHAINING_FORBIDDEN',
      });
    }
  }
}
