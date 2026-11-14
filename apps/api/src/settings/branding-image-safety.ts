import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

const MAX_IMAGE_VALUE_LENGTH = 1400 * 1024;
const MAX_IMAGE_PIXELS = 20_000_000;
const RASTER_FORMATS = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
} as const;

type BrandingImageField = 'logoUrl' | 'stampUrl';
type RasterFormat = typeof RASTER_FORMATS[keyof typeof RASTER_FORMATS];

function invalid(field: BrandingImageField): BadRequestException {
  return new BadRequestException({
    code: 'BRANDING_IMAGE_INVALID',
    field,
    message: 'Provide a supported image data URL or a valid HTTP(S) or local image URL.',
  });
}

function hasSignature(buffer: Buffer, format: RasterFormat): boolean {
  switch (format) {
    case 'png':
      return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case 'jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'webp':
      return buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF'
        && buffer.toString('ascii', 8, 12) === 'WEBP';
    case 'gif':
      return buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6));
  }
}

export async function assertBrandingImageValue(field: BrandingImageField, value: unknown): Promise<void> {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string' || value.length > MAX_IMAGE_VALUE_LENGTH) throw invalid(field);

  // Reject characters that URL parsers silently normalize, and ambiguous escapes.
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(value) || value.trim() !== value
    || /%(?![0-9a-f]{2})/i.test(value)) throw invalid(field);

  if (!value.startsWith('data:')) {
    const local = value.startsWith('/') && !value.startsWith('//');
    if (!local && !/^https?:\/\//i.test(value)) throw invalid(field);
    try {
      const url = local ? new URL(value, 'https://branding.invalid') : new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw invalid(field);
    } catch {
      throw invalid(field);
    }
    return;
  }

  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw invalid(field);
  const mime = match[1]!.toLowerCase();
  if (mime !== 'image/svg+xml' && !Object.prototype.hasOwnProperty.call(RASTER_FORMATS, mime)) {
    throw invalid(field);
  }
  const payload = match[2]!;
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0 || buffer.toString('base64') !== payload) throw invalid(field);
  // SVG compatibility covers its envelope only; never introduce an XML parser here.
  if (mime === 'image/svg+xml') return;

  const format = RASTER_FORMATS[mime as keyof typeof RASTER_FORMATS];
  if (!hasSignature(buffer, format)) throw invalid(field);
  try {
    const image = sharp(buffer, {
      failOn: 'warning',
      limitInputPixels: MAX_IMAGE_PIXELS,
      sequentialRead: true,
    });
    const metadata = await image.metadata();
    if (metadata.format !== format) throw invalid(field);
    await image.raw().toBuffer();
  } catch {
    throw invalid(field);
  }
}
