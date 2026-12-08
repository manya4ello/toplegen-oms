import {
  Body,
  Controller,
  ConflictException,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Param,
  Post,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import type { PermissionCode } from '../auth/auth.types';
import { DocumentGenerationService } from './document-generation.service';
import type {
  DocumentLanguage,
  DocumentType,
  GenerateDocumentRequest,
  UpdateTemplateRequest,
} from './document-generation.types';

@Controller('document-generation')
@UseGuards(AuthGuard, PermissionsGuard)
export class DocumentGenerationController {
  constructor(
    private readonly documentGenerationService: DocumentGenerationService,
  ) {}

  private assertEntityPermission(
    actor: AuthUser,
    entityType: string,
    mode: 'read' | 'write',
  ): void {
    const permissionMap: Record<
      string,
      { read: PermissionCode; write: PermissionCode }
    > = {
      quotation: { read: 'quotation.read', write: 'quotation.manage' },
      sales_order: { read: 'sales_order.read', write: 'sales_order.manage' },
      shipment: { read: 'shipment.read', write: 'shipment.write' },
    };
    const required = permissionMap[entityType]?.[mode];
    if (!required || !actor.permissions.includes(required)) {
      throw new ForbiddenException(
        `Missing permission to ${mode} ${entityType} documents`,
      );
    }
  }

  // --- Generate ---

  @Post('entity/:type/:id/generate')
  @RequirePermissions('dashboard.read')
  generateDocument(
    @Param('type') entityType: string,
    @Param('id') entityId: string,
    @Body() body: GenerateDocumentRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    this.assertEntityPermission(actor, entityType, 'write');
    return this.documentGenerationService
      .generateDocument(entityType, entityId, body, actor)
      .then(({ htmlContent: _, ...summary }) => ({ document: summary }));
  }

  // --- Generate shipment document package ---

  @Post('entity/shipment/:id/generate-package')
  @RequirePermissions('dashboard.read')
  async generateShipmentPackage(
    @Param('id') shipmentId: string,
    @Body() body: { language?: DocumentLanguage; documentTypes?: DocumentType[] },
    @CurrentUser() actor: AuthUser,
  ) {
    this.assertEntityPermission(actor, 'shipment', 'write');
    const ALLOWED_PACKAGE_TYPES = new Set<DocumentType>([
      'invoice', 'packing_list', 'cmr', 'air_waybill',
      'certificate_of_origin', 'technical_description',
      'bill_of_lading', 'consignment_note', 'shipment',
    ]);
    const defaultTypes: DocumentType[] = ['invoice', 'packing_list', 'cmr'];
    const types = (body.documentTypes?.length ? body.documentTypes : defaultTypes)
      .filter((t) => ALLOWED_PACKAGE_TYPES.has(t))
      .slice(0, 10);

    const results: Array<{ documentType: string; title: string; id: string }> = [];
    const errors: Array<{ documentType: string; error: string }> = [];

    for (const docType of types) {
      try {
        const doc = await this.documentGenerationService.generateDocument(
          'shipment', shipmentId, { documentType: docType, language: body.language }, actor,
        );
        results.push({ documentType: docType, title: doc.title, id: doc.id });
      } catch (err) {
        if (err instanceof ConflictException && (err.getResponse() as {code?:string}).code === 'CUSTOMER_PO_BUYER_UNRESOLVED') throw err;
        errors.push({ documentType: docType, error: 'Generation failed' });
      }
    }

    return { generated: results, errors, totalGenerated: results.length, totalErrors: errors.length };
  }

  // --- List generated documents for entity ---

  @Get('entity/:type/:id')
  @RequirePermissions('dashboard.read')
  async listGeneratedDocuments(
    @Param('type') entityType: string,
    @Param('id') entityId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    this.assertEntityPermission(actor, entityType, 'read');
    return {
      items: await this.documentGenerationService.listGeneratedDocuments(
        entityType,
        entityId,
      ),
    };
  }

  // --- Download generated document (HTML) ---

  @Get(':id/download')
  @RequirePermissions('dashboard.read')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Disposition', 'inline')
  // BUG-144: generated HTML comes from admin-customizable templates and could
  // contain <script>. Serve it under a CSP `sandbox` (no allow-scripts, no
  // allow-same-origin) so any embedded script cannot execute or touch the
  // authenticated origin's cookies/storage, while inline CSS/images still render.
  @Header(
    'Content-Security-Policy',
    "sandbox; default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data: https:",
  )
  @Header('X-Content-Type-Options', 'nosniff')
  async downloadDocument(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ) {
    const doc = await this.documentGenerationService.getGeneratedDocument(id);
    this.assertEntityPermission(actor, doc.entityType, 'read');
    return doc.htmlContent;
  }

  @Get(':id/pdf')
  @RequirePermissions('dashboard.read')
  async downloadPdf(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @CurrentUser() actor: AuthUser,
  ) {
    const doc = await this.documentGenerationService.getGeneratedDocument(id);
    this.assertEntityPermission(actor, doc.entityType, 'read');
    const artifact = await this.documentGenerationService.getGeneratedPdf(id);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${artifact.fileName}"`,
    );
    response.setHeader('Content-Length', String(artifact.content.length));
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(artifact.content);
  }

  // --- Mark as sent ---

  @Post(':id/mark-sent')
  @RequirePermissions('dashboard.read')
  async markAsSent(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    const doc = await this.documentGenerationService.getGeneratedDocument(id);
    this.assertEntityPermission(actor, doc.entityType, 'write');
    if (!actor.permissions.includes('email.send')) {
      throw new ForbiddenException('Missing permission to mark a document sent');
    }
    return this.documentGenerationService
      .markAsSent(id, actor)
      .then((doc) => ({ document: doc }));
  }

  // --- Templates ---

  @Get('templates')
  @RequirePermissions('dashboard.read')
  async listTemplates() {
    return { items: await this.documentGenerationService.listTemplates() };
  }

  @Get('templates/:type/:lang')
  @RequirePermissions('dashboard.read')
  async getTemplate(
    @Param('type') documentType: DocumentType,
    @Param('lang') language: DocumentLanguage,
  ) {
    return { template: await this.documentGenerationService.getTemplate(documentType, language) };
  }

  @Post('templates/:type/:lang')
  @RequirePermissions('admin.write')
  updateTemplate(
    @Param('type') documentType: DocumentType,
    @Param('lang') language: DocumentLanguage,
    @Body() body: UpdateTemplateRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.documentGenerationService
      .updateTemplate(documentType, language, body, actor)
      .then((template) => ({ template }));
  }

  @Delete('templates/:type/:lang/reset')
  @RequirePermissions('admin.write')
  resetTemplate(
    @Param('type') documentType: DocumentType,
    @Param('lang') language: DocumentLanguage,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.documentGenerationService
      .resetTemplateToDefault(documentType, language, actor)
      .then((template) => ({ template }));
  }
}
