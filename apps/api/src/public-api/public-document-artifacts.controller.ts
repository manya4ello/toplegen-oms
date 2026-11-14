import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { DocumentArtifactService } from '../documents/document-artifact.service';

/** Native service rechecks kind-specific permissions, tenant, CRM and attachment access. */
@Controller('api/v1/documents/artifacts')
@UseGuards(AuthGuard, PermissionsGuard)
export class PublicDocumentArtifactsController {
  constructor(private readonly artifacts: DocumentArtifactService) {}
  private employee(actor: AuthUser) {
    if (actor.portalCompanyId || actor.portalRole || actor.roles.includes('portal')) throw new ForbiddenException('Employee document publication only');
    return actor;
  }
  private query(query: Record<string, unknown>, key: string) {
    if (Object.keys(query).some(name => name !== key) || (query[key] !== undefined && typeof query[key] !== 'string')) throw new BadRequestException('Invalid document artifact query');
    return query[key] as string | undefined;
  }
  @Get(':kind')
  list(@Param('kind') kind: string, @Query() query: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.artifacts.list(kind, this.query(query, 'after'), this.employee(actor));
  }
  @Get(':kind/:id')
  read(@Param('kind') kind: string, @Param('id') id: string, @Query() query: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.artifacts.read(kind, id, this.employee(actor), this.query(query, 'operationId'));
  }
  @Get(':kind/:id/candidates')
  candidates(@Param('kind') kind: string, @Param('id') id: string, @Query() query: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.artifacts.candidates(kind, id, this.employee(actor), this.query(query, 'after'));
  }
  @Post(':kind/:id/prepare')
  prepare(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.artifacts.prepare(kind, id, body, this.employee(actor));
  }
  @Post(':kind/:id/confirm')
  confirm(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.artifacts.mutate(kind, id, body, this.employee(actor), true);
  }
  @Post(':kind/:id/unpublish')
  unpublish(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.artifacts.mutate(kind, id, body, this.employee(actor), false);
  }
}
