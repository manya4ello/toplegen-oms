import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { DocumentsService } from './documents.service';
import type { UpdateDocumentStatusRequest } from './documents.types';

@Controller('documents')
@UseGuards(AuthGuard, PermissionsGuard)
export class DocumentsController {
  constructor(private readonly documentsService: DocumentsService) {}

  @Get()
  @RequirePermissions('dashboard.read')
  async listDocuments() {
    return { items: await this.documentsService.listDocuments() };
  }

  @Get('entity/:type/:id')
  @RequirePermissions('dashboard.read')
  async listEntityDocuments(@Param('type') type: string, @Param('id') id: string) {
    return { items: await this.documentsService.listEntityDocuments(type, id) };
  }

  @Post(':id/status')
  @RequirePermissions('dashboard.read')
  updateDocumentStatus(
    @Param('id') id: string,
    @Body() body: UpdateDocumentStatusRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.documentsService.updateDocumentStatus(id, body, actor);
  }
}
