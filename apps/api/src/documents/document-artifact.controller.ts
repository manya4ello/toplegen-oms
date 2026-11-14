import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { DocumentArtifactService } from './document-artifact.service';

/** Kind-specific native permission and CRM checks are enforced by every service entrypoint. */
@Controller('documents/artifacts')
@UseGuards(AuthGuard, PermissionsGuard)
export class DocumentArtifactController {
  constructor(private readonly artifacts: DocumentArtifactService) {}

  @Get(':kind')
  list(@Param('kind') kind: string, @Query('after') after: string | undefined, @CurrentUser() actor: AuthUser) {
    return this.artifacts.list(kind, after, actor);
  }
  @Get(':kind/:id')
  read(@Param('kind') kind: string, @Param('id') id: string, @Query('operationId') operationId: string | undefined, @CurrentUser() actor: AuthUser) {
    return this.artifacts.read(kind, id, actor, operationId);
  }
  @Get(':kind/:id/candidates')
  candidates(@Param('kind') kind: string, @Param('id') id: string, @Query('after') after: string | undefined, @CurrentUser() actor: AuthUser) {
    return this.artifacts.candidates(kind, id, actor, after);
  }
  @Post(':kind/:id/prepare')
  prepare(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.artifacts.prepare(kind, id, body, actor);
  }
  @Post(':kind/:id/confirm')
  confirm(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.artifacts.mutate(kind, id, body, actor, true);
  }
  @Post(':kind/:id/unpublish')
  unpublish(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown, @CurrentUser() actor: AuthUser) {
    return this.artifacts.mutate(kind, id, body, actor, false);
  }
}
