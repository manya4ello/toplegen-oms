import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import {
  ATTACHMENTS_ANY_POLICY,
  assertFileTypeAllowed,
  UTF8_FILE_NAMES,
} from '../common/upload-safety';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import { ExternalInboundService } from './external-inbound.service';
import type { ExternalInboundInput } from './external-inbound.types';
import type { IntakeApplyRequest } from '../external-intake/external-intake.types';

@Controller('shipments/external-document-import')
@UseGuards(AuthGuard, PermissionsGuard)
export class ExternalInboundController {
  constructor(private readonly importService: ExternalInboundService) {}

  @Post('preview')
  @RequirePermissions('shipment.read')
  preview(@Body() body: ExternalInboundInput, @CurrentUser() actor: AuthUser) {
    return this.importService.preview(body, actor);
  }

  @Get('preview/:previewId')
  @RequirePermissions('shipment.read')
  lookup(
    @Param('previewId') previewId: string,
    @CurrentUser() actor: AuthUser,
  ) {
    return this.importService.lookup(previewId, actor);
  }

  @Post('apply')
  @RequirePermissions('shipment.write')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      ...UTF8_FILE_NAMES,
      limits: { fileSize: 25 * 1024 * 1024 },
    }),
  )
  async apply(
    @Body('payload') payloadRaw: string,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() actor: AuthUser,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Body('fileIds') fileIdsRaw?: string,
  ) {
    const key = idempotencyKey?.trim();
    if (!key || key.length > 160 || /[\u0000-\u001f\u007f]/.test(key))
      throw new BadRequestException({
        code: key ? 'IDEMPOTENCY_KEY_INVALID' : 'IDEMPOTENCY_KEY_REQUIRED',
        message:
          'Idempotency-Key is required and must be 160 characters or less',
      });
    let payload: IntakeApplyRequest;
    let fileIds: string[];
    try {
      payload = JSON.parse(payloadRaw) as IntakeApplyRequest;
      fileIds =
        fileIdsRaw === undefined ? [] : (JSON.parse(fileIdsRaw) as string[]);
    } catch {
      throw new BadRequestException('payload and fileIds must be valid JSON');
    }
    if (
      !payload ||
      Array.isArray(payload) ||
      Object.keys(payload).some(
        (field) =>
          !['previewId', 'previewHash', 'acknowledgedLineIds'].includes(field),
      )
    ) {
      throw new BadRequestException(
        'payload requires only previewId, previewHash and acknowledgedLineIds',
      );
    }
    if (
      !Array.isArray(fileIds) ||
      fileIds.length !== (files?.length ?? 0) ||
      fileIds.some((id) => typeof id !== 'string')
    )
      throw new BadRequestException(
        'fileIds must name each multipart original in order',
      );
    for (const file of files ?? []) {
      assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
      await assertUploadBytesSafe(file, 25 * 1024 * 1024);
    }
    // Permanent ledger binding owns replay. A transient outer wrapper would
    // incorrectly reject a ready receipt replay with no repeated multipart.
    return this.importService.apply(
      { ...payload, operationKey: key },
      (files ?? []).map((file, index) => ({ fileId: fileIds[index]!, file })),
      actor,
    );
  }
}
