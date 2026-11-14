import { BadRequestException } from '@nestjs/common';

export const MIN_PASSWORD_CODE_POINTS = 15;
/** bcrypt processes at most 72 input bytes; reject longer values instead of truncating. */
export const MAX_PASSWORD_UTF8_BYTES = 72;

export function getNewPasswordPolicyError(password: unknown): string | null {
  if (typeof password !== 'string' || password.trim().length === 0) {
    return 'Password must not be empty or only whitespace.';
  }

  if (Array.from(password).length < MIN_PASSWORD_CODE_POINTS) {
    return `Password must contain at least ${MIN_PASSWORD_CODE_POINTS} Unicode code points.`;
  }

  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
    return `Password must not exceed ${MAX_PASSWORD_UTF8_BYTES} UTF-8 bytes.`;
  }

  return null;
}

export function assertNewPassword(password: unknown): asserts password is string {
  const error = getNewPasswordPolicyError(password);
  if (error) throw new BadRequestException(error);
}
