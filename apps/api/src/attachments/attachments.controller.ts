import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  BadRequestException,
  Headers,
  ValidationPipe,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AttachmentsService } from './attachments.service';
import type {
  AttachmentCategory,
  AttachmentEntityType,
  UploadAttachmentRequest,
} from './attachments.types';
import {
  UTF8_FILE_NAMES,
  ATTACHMENTS_ANY_POLICY,
  assertFileTypeAllowed,
} from '../common/upload-safety';
import { IdempotencyService } from '../common/idempotency.service';
import { attachmentContentDisposition } from '../common/content-disposition';
import { AttachmentRegistrationDto } from './attachment-registration.dto';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';

function normalizeIdempotencyKey(value?: string): string | undefined {
  const key = value?.trim();
  if (!key) return undefined;
  if (key.length > 160 || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new BadRequestException({
      code: 'IDEMPOTENCY_KEY_INVALID',
      message: 'Idempotency-Key must be 160 characters or less',
    });
  }
  return key;
}

@Controller('attachments')
@UseGuards(AuthGuard, PermissionsGuard)
export class AttachmentsController {
  constructor(
    private readonly attachmentsService: AttachmentsService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  @Get('entity/:entityType/:entityId')
  async listByEntity(
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const key = normalizeIdempotencyKey(idempotencyKey);
    if (key) {
      const uploadResult =
        await this.attachmentsService.findUploadByIdempotencyKey(
          entityType as AttachmentEntityType,
          entityId,
          key,
          actor,
        );
      return { uploadResult };
    }
    return this.attachmentsService.listByEntity(
      entityType as AttachmentEntityType,
      entityId,
      actor,
    );
  }

  @Get(':id')
  getAttachment(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.attachmentsService.getAttachment(id, actor);
  }

  @Post()
  registerAttachment(
    @Body(new ValidationPipe({
      expectedType: AttachmentRegistrationDto,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      whitelist: true,
      forbidNonWhitelisted: false,
    })) body: UploadAttachmentRequest,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.attachmentsService.registerAttachment(body, actor);
  }

  /** Real binary upload (FEAT-064). multipart/form-data with `file` + entity fields. */
  // BUG-159: quota is reserved inside uploadBinary() by the real parsed file.size
  // (StorageQuotaGuard can't see a multipart file — it runs before multer).
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  async uploadBinary(
    @UploadedFile() file: Express.Multer.File,
    @Body()
    body: {
      entityType: AttachmentEntityType;
      entityId: string;
      entityLabel?: string;
      category?: AttachmentCategory;
      notes?: string;
    },
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    if (!body.entityType || !body.entityId) {
      throw new BadRequestException('entityType and entityId are required');
    }
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    if (body.entityType === 'proc_supplier_response') {
      throw new BadRequestException(
        'Supplier response files must use the dedicated evidence upload route',
      );
    }
    assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
    await assertUploadBytesSafe(file, 25 * 1024 * 1024);
    const key = normalizeIdempotencyKey(idempotencyKey);
    if (!key) return this.attachmentsService.uploadBinary(body, file, actor);

    const requestFingerprint = {
      entityType: body.entityType,
      entityId: body.entityId,
      entityLabel: body.entityLabel ?? null,
      category: body.category ?? null,
      notes: body.notes ?? null,
      fileName: file.originalname,
      fileSize: file.size,
      mimeType: file.mimetype,
      fileHash: createHash('sha256').update(file.buffer).digest('hex'),
    };
    const operation = {
      keyHash: createHash('sha256').update(key, 'utf8').digest('hex'),
      requestHash: createHash('sha256')
        .update(JSON.stringify(requestFingerprint), 'utf8')
        .digest('hex'),
      contentHash: requestFingerprint.fileHash,
    };
    const upload = () =>
      this.attachmentsService.uploadBinary(body, file, actor, operation);

    const result = await this.idempotencyService.run(
      {
        tenantId: actor.tenantId,
        userId: actor.id,
        key,
        method: 'POST',
        path: '/attachments/upload',
        requestBody: requestFingerprint,
      },
      upload,
    );
    return result.response;
  }

  @Get(':id/download')
  async downloadAttachment(
    @Param('id') id: string,
    @Res() res: Response,
    @CurrentUser() actor: AuthUser,
  ) {
    const file = await this.attachmentsService.getBinary(id, actor);
    if (!file) {
      res.status(404).json({ message: 'File not found on disk' });
      return;
    }
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      attachmentContentDisposition(file.fileName),
    );
    res.send(file.buffer);
  }

  @Delete(':id')
  deleteAttachment(@Param('id') id: string, @CurrentUser() actor: AuthUser) {
    return this.attachmentsService.deleteAttachment(id, actor);
  }
}
