import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { LegalDocumentsService } from './legal-documents.service';
import type {
  CreateLegalDocVersionDto,
  LegalDocType,
  RecordAcceptanceBodyDto,
  RecordAcceptanceDto,
} from './legal-documents.types';
import { SkipTenantGuard } from '../common/tenant.guard';

const DOC_TYPES: LegalDocType[] = ['terms', 'privacy', 'dpa'];

@Controller('legal-documents')
@SkipTenantGuard()
export class LegalDocumentsController {
  constructor(private readonly legalDocumentsService: LegalDocumentsService) {}

  private validateDocType(docType: string): void {
    if (!DOC_TYPES.includes(docType as LegalDocType)) {
      throw new BadRequestException(`Invalid docType. Must be one of: ${DOC_TYPES.join(', ')}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Public endpoints (no auth required)
  // ---------------------------------------------------------------------------

  /** GET /legal-documents/current/:docType — current active version, public. */
  @Get('current/:docType')
  getCurrentVersion(@Param('docType') docType: string) {
    this.validateDocType(docType);
    return this.legalDocumentsService.getCurrentVersion(docType as LegalDocType);
  }

  // ---------------------------------------------------------------------------
  // Authenticated endpoints
  // ---------------------------------------------------------------------------

  /** GET /legal-documents/versions/:docType — all versions for a doc type. */
  @Get('versions/:docType')
  @UseGuards(AuthGuard)
  getVersions(@Param('docType') docType: string) {
    this.validateDocType(docType);
    return this.legalDocumentsService.getVersions(docType as LegalDocType);
  }

  /**
   * GET /legal-documents/acceptance
   * Returns acceptance status for all 3 doc types for the current user.
   */
  @Get('acceptance')
  @UseGuards(AuthGuard)
  checkAcceptance(@CurrentUser() actor: AuthUser) {
    const tenantId = actor.tenantId ?? 'default';
    return this.legalDocumentsService.checkAcceptance(tenantId, actor.id, DOC_TYPES);
  }

  /**
   * GET /legal-documents/acceptance/history
   * Full acceptance history for the current user.
   */
  @Get('acceptance/history')
  @UseGuards(AuthGuard)
  getAcceptanceHistory(@CurrentUser() actor: AuthUser) {
    const tenantId = actor.tenantId ?? 'default';
    return this.legalDocumentsService.getAcceptanceHistory(tenantId, actor.id);
  }

  /**
   * POST /legal-documents/accept
   * Records acceptance of a document version for the current user.
   * IP is taken from x-forwarded-for header or req.ip; userAgent from the header.
   */
  @Post('accept')
  @UseGuards(AuthGuard)
  @HttpCode(200)
  async recordAcceptance(
    @Body() body: RecordAcceptanceBodyDto,
    @CurrentUser() actor: AuthUser,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    @Req() req: any,
  ) {
    const tenantId = actor.tenantId ?? 'default';

    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ??
      req.ip ??
      '';

    const userAgent = (req.headers['user-agent'] as string | undefined) ?? '';

    if (!body.versionId) {
      throw new BadRequestException('versionId is required');
    }

    const dto: RecordAcceptanceDto = {
      versionId: body.versionId,
      ip,
      userAgent,
    };

    return this.legalDocumentsService.recordAcceptance(tenantId, actor.id, dto, actor);
  }

  // ---------------------------------------------------------------------------
  // Admin endpoints
  // ---------------------------------------------------------------------------

  /**
   * POST /legal-documents/admin/versions
   * Creates a new document version. Requires admin.write (platform-level operation —
   * LegalDocumentVersion is global, not tenant-scoped).
   */
  @Post('admin/versions')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('admin.write')
  @HttpCode(201)
  createVersion(@Body() body: CreateLegalDocVersionDto) {
    return this.legalDocumentsService.createVersion(body);
  }
}
