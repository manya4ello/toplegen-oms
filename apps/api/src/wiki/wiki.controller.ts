import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { WikiService } from './wiki.service';
import { UTF8_FILE_NAMES, OFFICE_DOCUMENTS_POLICY, assertFileTypeAllowed } from '../common/upload-safety';
import { attachmentContentDisposition } from '../common/content-disposition';

@Controller('wiki')
@UseGuards(AuthGuard, PermissionsGuard)
export class WikiController {
  constructor(private readonly wikiService: WikiService) {}

  @Get('locales')
  @RequirePermissions('dashboard.read')
  async getLocales() {
    return this.wikiService.getLocales();
  }

  @Get('documents')
  @RequirePermissions('dashboard.read')
  async listDocuments(@Query('locale') locale?: string) {
    return this.wikiService.listDocuments(locale);
  }

  @Get('search')
  @RequirePermissions('dashboard.read')
  async search(@Query('q') q: string, @Query('locale') locale?: string) {
    return this.wikiService.search(q ?? '', locale);
  }

  /**
   * Metadata-only registration (legacy) — kept for backward compatibility.
   * Prefer POST /wiki/upload for real file uploads.
   */
  @Post('documents')
  @RequirePermissions('settings.manage')
  async registerDocument(
    @Body() body: {
      locale: string;
      fileName: string;
      fileSize: number;
      mimeType: string;
      storageKey?: string;
    },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.wikiService.registerDocument(body, actor.displayName);
  }

  /**
   * Binary upload + text extraction. BUG-095 fix.
   * Expects multipart/form-data with fields: file, locale.
   */
  // BUG-159: quota is reserved inside uploadDocument() by the real parsed
  // file.size (StorageQuotaGuard can't see a multipart file — runs before multer).
  @Post('upload')
  @RequirePermissions('settings.manage')
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 50 * 1024 * 1024 },
    }),
  )
  async uploadDocument(
    @UploadedFile() file: Express.Multer.File,
    @Body('locale') locale: string,
    @Body('relativePath') relativePath: string | undefined,
    @CurrentUser() actor: AuthUser,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    assertFileTypeAllowed(file, OFFICE_DOCUMENTS_POLICY);
    return this.wikiService.uploadDocument(
      locale,
      file,
      actor.displayName || actor.login,
      relativePath,
    );
  }

  @Get('documents/:id/content')
  @RequirePermissions('dashboard.read')
  async getContent(@Param('id') id: string) {
    const content = await this.wikiService.getDocumentContent(id);
    if (!content) {
      return { error: 'Not found' };
    }
    return content;
  }

  @Get('documents/:id/download')
  @RequirePermissions('settings.manage')
  async downloadDocument(@Param('id') id: string, @Res() res: Response) {
    const file = await this.wikiService.getDocumentFile(id);
    if (!file) {
      res.status(404).json({ message: 'File not found' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      attachmentContentDisposition(file.fileName),
    );
    res.send(file.buffer);
  }

  @Delete('documents/:id')
  @RequirePermissions('settings.manage')
  async deleteDocument(@Param('id') id: string) {
    return this.wikiService.deleteDocument(id);
  }

  @Delete('locales/:locale')
  @RequirePermissions('settings.manage')
  async deleteLocale(@Param('locale') locale: string) {
    return this.wikiService.deleteLocale(locale);
  }
}
