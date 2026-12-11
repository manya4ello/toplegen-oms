import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CompaniesService } from './companies.service';
import type {
  UpsertCompanyContactRequest,
  UpdateCompanyRequest,
  UpsertCompanyRequest,
} from './companies.types';
import { parsePaginationParams, paginateArray } from '../common/pagination';
import { applySort } from '../common/sort';
import {
  UTF8_FILE_NAMES,
  ATTACHMENTS_ANY_POLICY,
  assertFileTypeAllowed,
} from '../common/upload-safety';
import { attachmentContentDisposition } from '../common/content-disposition';

const COMPANY_SORT_FIELDS = {
  displayName: (c: { displayName: string }) => c.displayName,
  name: (c: { displayName: string }) => c.displayName,
  status: (c: { isActive: boolean }) => (c.isActive ? 'active' : 'inactive'),
  location: (c: { city: string }) => c.city,
  city: (c: { city: string }) => c.city,
  manager: (c: { manager: string }) => c.manager,
  taxId: (c: { taxId: string }) => c.taxId,
  countryCode: (c: { countryCode: string }) => c.countryCode,
};

@Controller('companies')
@UseGuards(AuthGuard, PermissionsGuard)
export class CompaniesController {
  constructor(private readonly companiesService: CompaniesService) {}

  @Get()
  @RequirePermissions('companies.read')
  async listCompanies(
    @Query('q') q?: string,
    @Query('roles') roles?: string,
    @Query('sort') sort?: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
    @CurrentUser() actor?: AuthUser,
  ) {
    const { limit, offset } = parsePaginationParams(limitRaw, offsetRaw);
    const items = await this.companiesService.listCompanies(q, roles, actor);
    return paginateArray(
      applySort(items, sort, COMPANY_SORT_FIELDS),
      offset,
      limit,
    );
  }

  @Get('manager-options')
  @RequirePermissions('companies.write')
  managerOptions(@CurrentUser() actor: AuthUser, @Query('q') query?: string) {
    return this.companiesService.managerOptions(actor, query);
  }

  @Get(':id')
  @RequirePermissions('companies.read')
  getCompany(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.companiesService.getCompanyWorkspace(id, actor);
  }

  @Get(':id/workspace')
  @RequirePermissions('companies.read')
  getCompanyWorkspace(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.companiesService.getCompanyWorkspace(id, actor);
  }

  @Get(':id/contacts')
  @RequirePermissions('companies.read')
  async listContacts(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return {
      items: await this.companiesService.listContacts(id, actor),
    };
  }

  @Get(':id/documents')
  @RequirePermissions('companies.read')
  listDocuments(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.companiesService.listDocuments(id, actor);
  }

  @Get(':id/activities')
  @RequirePermissions('companies.read')
  listActivities(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.companiesService.listActivities(id, actor);
  }

  @Post(':id/activities')
  @RequirePermissions('companies.write')
  createActivity(
    @Param('id') id: string,
    @Body() body: { date: string; type: string; title: string; body?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.createActivity(id, body, actor);
  }

  @Patch(':id/activities/:activityId')
  @RequirePermissions('companies.write')
  updateActivity(
    @Param('id') id: string,
    @Param('activityId') activityId: string,
    @Body()
    body: { date?: string; type?: string; title?: string; body?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.updateActivity(id, activityId, body, actor);
  }

  @Delete(':id/activities/:activityId')
  @RequirePermissions('companies.write')
  @HttpCode(200)
  deleteActivity(
    @Param('id') id: string,
    @Param('activityId') activityId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.deleteActivity(id, activityId, actor);
  }

  @Post()
  @RequirePermissions('companies.write')
  createCompany(
    @Body() body: UpsertCompanyRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.createCompany(body, actor);
  }

  @Patch(':id')
  @RequirePermissions('companies.write')
  async updateCompany(
    @Param('id') id: string,
    @Body() body: UpdateCompanyRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    const workspace = await this.companiesService.updateCompany(id, body, actor);
    return CompaniesService.projectWorkspaceForActor(workspace, actor);
  }

  @Delete(':id')
  @RequirePermissions('companies.write')
  deleteCompany(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.companiesService.deleteCompany(id, actor);
  }

  @Post(':id/contacts')
  @RequirePermissions('companies.write')
  createContact(
    @Param('id') id: string,
    @Body() body: UpsertCompanyContactRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.createContact(id, body, actor);
  }

  @Patch(':id/contacts/:contactId')
  @RequirePermissions('companies.write')
  updateContact(
    @Param('id') id: string,
    @Param('contactId') contactId: string,
    @Body() body: UpsertCompanyContactRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.updateContact(id, contactId, body, actor);
  }

  @Get(':id/channels')
  @RequirePermissions('companies.read')
  listChannels(@Param('id') id: string) {
    return this.companiesService.listChannels(id);
  }

  @Post(':id/channels')
  @RequirePermissions('companies.write')
  createChannel(
    @Param('id') id: string,
    @Body()
    body: {
      platform: string;
      externalId: string;
      label?: string;
      capabilities?: string[];
    },
  ) {
    return this.companiesService.createChannel(id, body);
  }

  @Patch(':id/channels/:channelId')
  @RequirePermissions('companies.write')
  updateChannel(
    @Param('id') id: string,
    @Param('channelId') channelId: string,
    @Body()
    body: {
      platform?: string;
      externalId?: string;
      label?: string;
      capabilities?: string[];
      isActive?: boolean;
    },
  ) {
    return this.companiesService.updateChannel(id, channelId, body);
  }

  @Delete(':id/channels/:channelId')
  @RequirePermissions('companies.write')
  @HttpCode(204)
  deleteChannel(
    @Param('id') id: string,
    @Param('channelId') channelId: string,
  ) {
    return this.companiesService.deleteChannel(id, channelId);
  }

  // ── Price history (past purchases by this company) ─────────────────────

  @Get(':id/price-history')
  @RequirePermissions('companies.read')
  getPriceHistory(@Param('id') companyId: string) {
    return this.companiesService.getCompanyPriceHistory(companyId);
  }

  // ── Activity attachments ─────────────────────────────────────────────────

  @Get(':id/activities/:activityId/attachments')
  @RequirePermissions('companies.read')
  listAttachments(
    @Param('id') companyId: string,
    @Param('activityId') activityId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.listActivityAttachments(companyId, activityId, actor);
  }

  @Post(':id/activities/:activityId/attachments')
  @RequirePermissions('companies.write')
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  uploadAttachment(
    @Param('id') companyId: string,
    @Param('activityId') activityId: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
    return this.companiesService.uploadActivityAttachment(
      companyId,
      activityId,
      file,
      actor,
    );
  }

  @Get(':id/activities/:activityId/attachments/:fileId/download')
  @RequirePermissions('companies.read')
  async downloadAttachment(
    @Param('id') companyId: string,
    @Param('activityId') activityId: string,
    @Param('fileId') fileId: string,
    @CurrentUser() actor: AuthUser,
    @Res() res: Response,
  ) {
    const { stream, fileName, mimeType } =
      await this.companiesService.downloadActivityAttachment(companyId, activityId, fileId, actor);
    res.setHeader('Content-Type', mimeType);
    res.setHeader(
      'Content-Disposition',
      attachmentContentDisposition(fileName),
    );
    stream.pipe(res);
  }

  @Delete(':id/activities/:activityId/attachments/:fileId')
  @RequirePermissions('companies.write')
  @HttpCode(204)
  deleteAttachment(
    @Param('id') companyId: string,
    @Param('activityId') activityId: string,
    @Param('fileId') fileId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.companiesService.deleteActivityAttachment(
      companyId,
      activityId,
      fileId,
      actor,
    );
  }
}
