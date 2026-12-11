import { noIdempotencyEffect } from '../common/idempotency-retention';
import type { ParticipantsInput } from '../common/transaction-participants';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { AllowServicePrincipal } from '../auth/service-principal.decorator';
import { serviceCompanyView } from './service-principal-views';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { CompaniesService } from '../companies/companies.service';
import { resolveExactContact } from '../companies/contact-resolution';
import type { UpdateCompanyRequest, UpsertCompanyRequest } from '../companies/companies.types';
import { ProductsService } from '../products/products.service';
import type { RfqParticipantCorrectionCommand } from '../rfqs/rfq-participant-correction';
import { RfqsService } from '../rfqs/rfqs.service';
import type {
  CreateRfqRequest,
  ReviewedRfqIntakeCommand,
  UpdateRfqRequest,
  UpdateRfqStatusRequest,
} from '../rfqs/rfqs.types';
import { paginateArray, parsePaginationParams } from '../common/pagination';

const COST_VISIBLE_ROLES = new Set(['system_admin', 'director', 'purchaser']);

function stripCostFields<T extends Record<string, unknown>>(
  item: T,
  canSeeCost: boolean,
): T {
  if (canSeeCost) return item;
  const { costPrice: _, costCurrencyCode: __, ...rest } = item;
  return { ...rest, costPrice: null, costCurrencyCode: null } as unknown as T;
}

function applyPriceVisibility<T>(data: T, actor: AuthUser): T {
  const canSeeCost =
    actor.roles?.some((role) => COST_VISIBLE_ROLES.has(role)) ?? false;
  if (
    data &&
    typeof data === 'object' &&
    'items' in data &&
    Array.isArray(data.items)
  ) {
    return {
      ...data,
      items: data.items.map((item: Record<string, unknown>) =>
        stripCostFields(item, canSeeCost),
      ),
    } as T;
  }
  if (
    data &&
    typeof data === 'object' &&
    'product' in data &&
    typeof data.product === 'object'
  ) {
    return {
      ...data,
      product: stripCostFields(
        data.product as Record<string, unknown>,
        canSeeCost,
      ),
    } as T;
  }
  return data;
}

@Controller('api/v1')
@UseGuards(AuthGuard, PermissionsGuard)
export class PublicApiController {
  constructor(
    private readonly companiesService: CompaniesService,
    private readonly productsService: ProductsService,
    private readonly rfqsService: RfqsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Get('companies')
  @AllowServicePrincipal()
  @RequirePermissions('companies.read')
  async listCompanies(
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string,
    @Query('roles') roles?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.companiesService.listCompanies(q, roles, actor);
    return paginateArray(
      actor.principalType === 'service' ? items.map(serviceCompanyView) : items,
      offset,
      limit,
    );
  }

  @Get('companies/:id')
  @AllowServicePrincipal()
  @RequirePermissions('companies.read')
  async getCompany(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    const workspace = await this.companiesService.getCompanyWorkspace(id, actor);
    return actor.principalType === 'service'
      ? { ...workspace, company: serviceCompanyView(workspace.company) }
      : workspace;
  }

  @Post('companies')
  @HttpCode(200)
  @RequirePermissions('companies.write')
  createCompany(
    @CurrentUser() actor: AuthUser,
    @Body() body: Partial<UpsertCompanyRequest>,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const input = this.normalizeCompanyCreate(body);
    return this.runIdempotent(
      actor,
      submissionId,
      'POST',
      '/api/v1/companies',
      input,
      () => this.companiesService.createCompany(input, actor),
    );
  }

  @Patch('companies/:id')
  @RequirePermissions('companies.write')
  async updateCompany(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() body: UpdateCompanyRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    const workspace = await this.runIdempotent(
      actor,
      submissionId,
      'PATCH',
      `/api/v1/companies/${id}`,
      body,
      () => this.companiesService.updateCompany(id, body, actor),
    );
    return CompaniesService.projectWorkspaceForActor(workspace, actor);
  }

  @Get('products')
  @AllowServicePrincipal()
  @RequirePermissions('products.read')
  async listProducts(
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const page = await this.productsService.listProductPage({
      query: q,
      limit,
      offset,
    });
    return applyPriceVisibility(page, actor);
  }

  @Get('products/:id')
  @AllowServicePrincipal()
  @RequirePermissions('products.read')
  async getProduct(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    const workspace = await this.productsService.getProductWorkspace(id, actor);
    return applyPriceVisibility(workspace, actor);
  }

  @Get('rfqs')
  @AllowServicePrincipal()
  @RequirePermissions('rfq.read')
  async listRfqs(
    @Query('q') q?: string,
    @Query('status') status?: string,
    @Query('companyId') companyId?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.rfqsService.listRfqs(q, status, companyId);
    return paginateArray(items, offset, limit);
  }

  @Get('rfqs/:id')
  @AllowServicePrincipal()
  @RequirePermissions('rfq.read')
  getRfq(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.rfqsService.getRfqWorkspace(id, actor);
  }

  @Post('rfqs')
  @AllowServicePrincipal()
  @HttpCode(200)
  @RequirePermissions('rfq.write', 'companies.read')
  async createRfq(
    @CurrentUser() actor: AuthUser,
    @Body() body: CreateRfqRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Req() request?: AuthenticatedRequest,
  ) {
    const submissionId = this.requireIdempotencyKey(idempotencyKey);
    return this.runIdempotent(
      actor,
      submissionId,
      'POST',
      '/api/v1/rfqs',
      body,
      async () => {
        const input = await this.normalizePublicCreateRfq(body, actor);
        const isMcp = request?.authContext?.source === 'mcp_oauth' || (
          request?.authContext?.source === 'api_token' &&
          request.authContext.tokenName?.trim().toLowerCase().startsWith('mcp:')
        );
        return this.rfqsService.confirmReviewedIntake(
          this.toReviewedIntake(input, actor),
          actor,
          submissionId,
          {
            sourceType: isMcp ? 'mcp' : 'offline',
            sourceChannel: isMcp ? 'mcp:public-api' : 'public-api',
            label: isMcp ? 'MCP public API' : 'Public REST API',
          },
        );
      },
    );
  }

  @Patch('rfqs/:id')
  @RequirePermissions('rfq.write')
  async updateRfq(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() body: UpdateRfqRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.runIdempotent(
      actor,
      idempotencyKey,
      'PATCH',
      `/api/v1/rfqs/${id}`,
      body,
      async () => this.rfqsService.updateRfq(id, body, actor, '/api/v1'),
    );
  }

  @Get('rfqs/:id/participant-correction/impact')
  @RequirePermissions('rfq.read', 'companies.read')
  getRfqParticipantCorrectionImpact(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.rfqsService.getParticipantCorrectionImpact(id, actor);
  }

  @Patch('rfqs/:id/participant-correction')
  @RequirePermissions('rfq.read', 'rfq.write', 'companies.read')
  correctRfqParticipant(
    @Param('id') id: string,
    @Body() body: RfqParticipantCorrectionCommand,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.rfqsService.correctParticipant(id, body, actor, this.requireIdempotencyKey(key));
  }

  @Patch('rfqs/:id/participants')
  @RequirePermissions('rfq.write', 'companies.read')
  updateRfqParticipants(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: { expectedVersion: number; participants: ParticipantsInput }, @Headers('idempotency-key') key?: string) {
    return this.runIdempotent(actor, key, 'PATCH', `/api/v1/rfqs/${id}/participants`, body, () => this.rfqsService.updateParticipants(id, body, actor));
  }

  @Patch('rfqs/:id/status')
  @RequirePermissions('rfq.write')
  async updateRfqStatus(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body() body: UpdateRfqStatusRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.runIdempotent(
      actor,
      idempotencyKey,
      'PATCH',
      `/api/v1/rfqs/${id}/status`,
      body,
      async () => this.rfqsService.updateStatus(id, body, actor),
    );
  }

  private async normalizePublicCreateRfq(
    body: CreateRfqRequest,
    actor: AuthUser,
  ): Promise<CreateRfqRequest> {
    const requesterCompanyId = body.requesterCompanyId?.trim();
    if (!requesterCompanyId) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'COMPANY_ID_REQUIRED',
        message:
          'Public REST RFQ create requires requesterCompanyId. Resolve the company first or use the confirm-first RFQ action API.',
        suggestedActions: [
          'call_resolve_company',
          'use_actions_rfqs_prepare',
          'create_company_before_retry',
        ],
      }));
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'At least one RFQ line is required',
        suggestedActions: ['add_rfq_line'],
      }));
    }

    let workspace: Awaited<ReturnType<CompaniesService['getCompanyWorkspace']>>;
    try {
      workspace =
        await this.companiesService.getCompanyWorkspace(requesterCompanyId);
      const visible = await this.companiesService.listCompanies(
        workspace.company.displayName,
        undefined,
        actor,
      );
      if (!visible.some((company) => company.id === requesterCompanyId)) {
        throw new Error('Company is outside actor visibility');
      }
    } catch {
      throw noIdempotencyEffect(new NotFoundException({
        code: 'COMPANY_NOT_FOUND',
        message: 'Requester company not found or not visible to this user',
        suggestedActions: [
          'call_resolve_company',
          'ask_user_to_choose_company',
          'create_company_before_retry',
        ],
      }));
    }

    const contact = resolveExactContact(workspace.contacts, {
      id: body.requesterContactId,
      name: body.requesterContactName,
      email: body.requesterContactEmail,
    });
    if (contact.status === 'not_found') {
      throw noIdempotencyEffect(new NotFoundException({
        code: 'CONTACT_NOT_FOUND',
        message: 'Requester contact was not found for the selected company',
        suggestedActions: [
          'ask_user_to_choose_contact',
          'retry_with_contact_id',
          'omit_contact_if_unknown',
        ],
      }));
    }
    if (contact.status === 'ambiguous') {
      throw noIdempotencyEffect(new ConflictException({
        code: 'AMBIGUOUS_CONTACT',
        message: 'More than one contact exactly matches the supplied fields',
        candidates: contact.matches.map((candidate) => ({
          id: candidate.id,
          name: candidate.fullName,
          email: candidate.email,
        })),
        suggestedActions: ['retry_with_contact_id'],
      }));
    }
    const resolvedContact = contact.status === 'exact' ? contact.contact : null;
    return {
      ...body,
      requesterCompanyId,
      requesterCompanyName: workspace.company.displayName,
      requesterContactId: resolvedContact?.id,
      requesterContactName: resolvedContact?.fullName,
      requesterContactEmail: resolvedContact?.email || undefined,
    };
  }

  private toReviewedIntake(
    body: CreateRfqRequest,
    actor: AuthUser,
  ): ReviewedRfqIntakeCommand {
    return {
      requesterCompanyId: body.requesterCompanyId ?? '',
      requesterCompanyName: body.requesterCompanyName,
      requesterContactId: body.requesterContactId,
      requesterContactName: body.requesterContactName,
      responsibleUserId: body.responsibleUserId ?? actor.id,
      responsibleUserName: body.responsibleUser ?? actor.displayName,
      responsibleRoleCode: body.responsibleRoleCode ?? actor.roles?.[0] ?? '',
      nextAction:
        body.nextAction?.trim() ||
        'Review the API-submitted request and start sourcing',
      targetResponseAt: body.targetResponseAt,
      waitingPartyType: body.waitingPartyType,
      waitingPartyId: body.waitingPartyId,
      waitingPartyName: body.waitingPartyName,
      waitingReason: body.waitingReason,
      sourceNotes:
        body.notes?.trim() || 'RFQ submitted through the public REST API',
      lines: (body.lines ?? []).map((line) => ({
        requestedText: line.requestedText,
        productId: line.productId,
        productName: line.productName,
        quantity: line.quantity ?? null,
        uom: line.uom?.trim() || 'pcs',
        targetPrice: line.targetPrice,
        requestedDueDate: line.requestedDueDate,
      })),
    };
  }

  private normalizeCompanyCreate(
    body: Partial<UpsertCompanyRequest>,
  ): UpsertCompanyRequest {
    return {
      legalName: body.legalName?.trim() ?? '',
      displayName: body.displayName?.trim() ?? '',
      countryCode: body.countryCode?.trim().toUpperCase() ?? '',
      taxId: body.taxId?.trim() ?? '',
      manager: body.manager?.trim() ?? '',
      city: body.city?.trim() ?? '',
      ...(body.addresses !== undefined && { addresses: body.addresses }),
      notes: body.notes?.trim() ?? '',
      roles: this.normalizeCompanyRoles(body.roles),
      isActive: body.isActive ?? true,
      ...(body.creditLimit !== undefined
        ? { creditLimit: body.creditLimit }
        : {}),
      ...(body.creditLimitCurrency !== undefined
        ? { creditLimitCurrency: body.creditLimitCurrency }
        : {}),
      ...(body.defaultPaymentTerms !== undefined
        ? { defaultPaymentTerms: body.defaultPaymentTerms }
        : {}),
      ...(body.defaultIncoterm !== undefined
        ? { defaultIncoterm: body.defaultIncoterm }
        : {}),
    };
  }

  private normalizeCompanyRoles(roles: string[] | undefined): string[] {
    if (!Array.isArray(roles)) {
      throw new BadRequestException({
        code: 'COMPANY_ROLES_REQUIRED',
        message: 'At least one company role is required',
      });
    }
    const normalized = Array.from(
      new Set(
        roles
          .filter((role): role is string => typeof role === 'string')
          .map((role) => role.trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    if (normalized.length === 0) {
      throw new BadRequestException({
        code: 'COMPANY_ROLES_REQUIRED',
        message: 'At least one company role is required',
      });
    }
    return normalized;
  }

  private async runIdempotent<T extends object>(
    actor: AuthUser,
    idempotencyKey: string | undefined,
    method: string,
    path: string,
    requestBody: unknown,
    fn: () => Promise<T> | T,
  ): Promise<T & { idempotentReplay?: boolean }> {
    const result = await this.idempotencyService.run<T>(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key: idempotencyKey,
        method,
        path,
        requestBody,
      },
      async () => fn(),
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
        message: 'Idempotency-Key is required for this mutation',
      });
    }
    return key;
  }
}
