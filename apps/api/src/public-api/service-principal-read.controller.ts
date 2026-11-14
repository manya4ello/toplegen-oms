import { Controller, Get, Param, ParseUUIDPipe, Query, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { AllowServicePrincipal } from '../auth/service-principal.decorator';
import type { AuthUser } from '../auth/auth.types';
import { parsePaginationParams } from '../common/pagination';
import { ServicePrincipalReadService } from './service-principal-read.service';

@Controller('api/v1')
@UseGuards(AuthGuard, PermissionsGuard)
export class ServicePrincipalReadController {
  constructor(private readonly reads: ServicePrincipalReadService) {}

  @Get('companies/:id/customer-documents')
  @AllowServicePrincipal()
  @RequirePermissions('companies.read', 'sales_order.read')
  customerDocuments(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser,
    @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.reads.customerDocuments(id, actor, limit, offset);
  }

  @Get('companies/:id/customer-balances')
  @AllowServicePrincipal()
  @RequirePermissions('companies.read', 'sales_order.read')
  customerBalances(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser,
    @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    return this.reads.customerBalances(id, actor, limit, offset);
  }

  @Get('shipments/:id/documents')
  @AllowServicePrincipal()
  @RequirePermissions('shipment.read', 'sales_order.read', 'companies.read')
  shipmentDocuments(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return this.reads.shipmentDocuments(id, actor);
  }

  @Get('shipments/:id/documents/:documentId/pdf')
  @AllowServicePrincipal()
  @RequirePermissions('shipment.read', 'sales_order.read', 'companies.read')
  async shipmentDocumentPdf(@Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string,
    @CurrentUser() actor: AuthUser, @Res({ passthrough: true }) response: Response) {
    const artifact = await this.reads.shipmentDocumentPdf(id, documentId, actor);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Disposition', `attachment; filename="${artifact.fileName}"`);
    response.setHeader('Content-Length', String(artifact.content.length));
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(artifact.content);
  }
}
