import { BadRequestException } from '@nestjs/common';

export function parseBooleanQueryParam(
  value: string | undefined,
  field: string,
): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new BadRequestException(`${field} must be true or false`);
}
