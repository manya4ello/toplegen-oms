import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { IsIn, IsInt, IsString, Matches, Max, Min, ValidateIf, validateSync } from 'class-validator';
import type { AttachmentCategory, UploadAttachmentRequest } from './attachments.types';

const CLIENT_ENTITY_TYPES: UploadAttachmentRequest['entityType'][] = [
  'rfq', 'quotation', 'sales_order', 'purchase_order', 'direct_trade_record',
  'shipment', 'claim', 'return', 'company', 'product', 'activity', 'contract',
];
const CATEGORIES: AttachmentCategory[] = [
  'specification', 'signed_document', 'photo', 'certificate', 'invoice',
  'insurance', 'customs', 'correspondence', 'other',
];

export class AttachmentRegistrationDto {
  @IsString()
  @IsIn(CLIENT_ENTITY_TYPES)
  entityType!: UploadAttachmentRequest['entityType'];

  @IsString()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  entityId!: string;

  @IsString()
  @Matches(/\S/)
  fileName!: string;

  @IsInt()
  @Min(1)
  @Max(25 * 1024 * 1024)
  fileSize!: number;

  @ValidateIf((_object, value) => value != null && value !== '')
  @IsString()
  @Matches(/^(?:image\/|application\/pdf|application\/vnd|text\/)/)
  // MIME token/parameter shape, without adding a subtype length ceiling.
  @Matches(/^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+(?:[ \t]*;[^\x00-\x08\x0a-\x1f\x7f]*)?[ \t]*(?![\s\S])/i)
  mimeType?: string | null;

  @ValidateIf((_object, value) => value != null)
  @IsString()
  entityLabel?: string | null;

  @ValidateIf((_object, value) => value != null)
  @IsString()
  notes?: string | null;

  @ValidateIf((_object, value) => value != null && value !== '')
  @IsString()
  @IsIn(CATEGORIES)
  category?: AttachmentCategory | '' | null;
}

/** Also used by direct service callers, which bypass the HTTP ValidationPipe. */
export function parseAttachmentRegistration(input: unknown): UploadAttachmentRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Attachment metadata must be an object');
  }
  const dto = plainToInstance(AttachmentRegistrationDto, input, { enableImplicitConversion: false });
  if (validateSync(dto, { whitelist: true, forbidNonWhitelisted: false }).length) {
    throw new BadRequestException('Invalid attachment metadata');
  }
  // Server-owned identity/storage/hash fields never enter the returned request.
  return {
    entityType: dto.entityType, entityId: dto.entityId,
    fileName: dto.fileName, fileSize: dto.fileSize, mimeType: dto.mimeType || '',
    entityLabel: dto.entityLabel ?? undefined, notes: dto.notes ?? undefined,
    category: dto.category || undefined,
  };
}
