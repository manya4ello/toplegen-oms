import { BadRequestException } from '@nestjs/common';
import type { UpdateProductRequest, UpsertProductRequest } from './products.types';

type CreateProductData = UpsertProductRequest & {
  manufacturerPartNumber: string | null;
};

/** Validate only explicitly supplied canonical PATCH fields. */
export function normalizeUpdateProductInput(input: unknown): UpdateProductRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Product patch must be an object');
  }
  const fields = input as Record<string, unknown>;
  const patch: UpdateProductRequest = {};
  for (const field of ['internalCode', 'defaultName', 'baseUom', 'brand',
    'manufacturer', 'category', 'description'] as const) {
    if (!Object.prototype.hasOwnProperty.call(fields, field)) continue;
    const value = fields[field];
    if (field === 'description' && value === null) { patch.description = ''; continue; }
    if (typeof value !== 'string') throw new BadRequestException(`${field} must be a string`);
    const normalized = value.trim();
    if ((field === 'defaultName' || field === 'baseUom') && !normalized) {
      throw new BadRequestException(`${field} must not be blank`);
    }
    patch[field] = normalized;
  }
  if (patch.internalCode !== undefined) patch.internalCode = patch.internalCode.toUpperCase();
  if (patch.baseUom !== undefined) patch.baseUom = patch.baseUom.toLowerCase();
  for (const field of ['isActive', 'tracksSerial', 'tracksBatch'] as const) {
    if (!Object.prototype.hasOwnProperty.call(fields, field)) continue;
    if (typeof fields[field] !== 'boolean') throw new BadRequestException(`${field} must be a boolean`);
    patch[field] = fields[field];
  }
  return patch;
}

/** Validate create input before building a workspace or attempting any write. */
export function normalizeCreateProductInput(input: unknown): CreateProductData {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new BadRequestException('Product input must be an object');
  }
  const fields = input as Record<string, unknown>;

  function aliasedString(
    canonical: string,
    alias: string,
    normalize: (value: string) => string,
    required: boolean,
  ): string {
    const canonicalValue = fields[canonical];
    const aliasValue = fields[alias];
    for (const [field, value] of [
      [canonical, canonicalValue],
      [alias, aliasValue],
    ] as const) {
      if (value !== undefined && typeof value !== 'string') {
        throw new BadRequestException(`${field} must be a string`);
      }
    }
    const normalizedCanonical = typeof canonicalValue === 'string'
      ? normalize(canonicalValue) : undefined;
    const normalizedAlias = typeof aliasValue === 'string'
      ? normalize(aliasValue) : undefined;
    if (
      normalizedCanonical !== undefined &&
      normalizedAlias !== undefined &&
      normalizedCanonical !== normalizedAlias
    ) {
      throw new BadRequestException(`${canonical} conflicts with ${alias}`);
    }
    const value = normalizedCanonical ?? normalizedAlias ?? '';
    if (required && !value) {
      throw new BadRequestException(`${canonical}/${alias} is required`);
    }
    return value;
  }

  function optionalText(field: string): string {
    const value = fields[field];
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') {
      throw new BadRequestException(`${field} must be a string`);
    }
    return value.trim();
  }

  function boolean(field: string, optional = false): boolean {
    const value = fields[field];
    if (optional && value === undefined) return false;
    if (typeof value !== 'boolean') {
      throw new BadRequestException(`${field} must be a boolean`);
    }
    return value;
  }

  const manufacturerPartNumber = fields.manufacturerPartNumber;
  if (
    manufacturerPartNumber !== undefined &&
    manufacturerPartNumber !== null &&
    typeof manufacturerPartNumber !== 'string'
  ) {
    throw new BadRequestException('manufacturerPartNumber must be a string or null');
  }

  return {
    internalCode: aliasedString(
      'internalCode', 'code', (value) => value.trim().toUpperCase(), false,
    ),
    defaultName: aliasedString('defaultName', 'name', (value) => value.trim(), true),
    baseUom: aliasedString('baseUom', 'uom', (value) => value.trim().toLowerCase(), true),
    brand: optionalText('brand'),
    manufacturer: optionalText('manufacturer'),
    category: optionalText('category'),
    description: optionalText('description'),
    manufacturerPartNumber: manufacturerPartNumber ?? null,
    isActive: boolean('isActive'),
    tracksSerial: boolean('tracksSerial', true),
    tracksBatch: boolean('tracksBatch', true),
  };
}
