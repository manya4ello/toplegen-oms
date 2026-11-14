import { BadRequestException } from '@nestjs/common';
import {
  assertNewPassword,
  getNewPasswordPolicyError,
  MAX_PASSWORD_UTF8_BYTES,
  MIN_PASSWORD_CODE_POINTS,
} from './password-policy';

describe('new password policy', () => {
  it('requires at least 15 Unicode code points, not UTF-16 code units', () => {
    expect(MIN_PASSWORD_CODE_POINTS).toBe(15);
    expect(getNewPasswordPolicyError('🔐'.repeat(15))).toBeNull();
    expect(getNewPasswordPolicyError('🔐'.repeat(14))).toContain('15');
  });

  it('accepts passwords through the bcrypt UTF-8 byte boundary and rejects overflow', () => {
    expect(MAX_PASSWORD_UTF8_BYTES).toBe(72);
    expect(getNewPasswordPolicyError('a'.repeat(72))).toBeNull();
    expect(getNewPasswordPolicyError('a'.repeat(73))).toContain('72');
    expect(getNewPasswordPolicyError('🔐'.repeat(18))).toBeNull();
    expect(getNewPasswordPolicyError('🔐'.repeat(19))).toContain('72');
  });

  it('rejects missing, empty, and Unicode-whitespace-only passwords', () => {
    expect(getNewPasswordPolicyError(undefined)).toBeTruthy();
    expect(getNewPasswordPolicyError('')).toBeTruthy();
    expect(getNewPasswordPolicyError(' \t\n\u2003'.repeat(4))).toBeTruthy();
    expect(() => assertNewPassword(' '.repeat(20))).toThrow(BadRequestException);
  });

  it('preserves surrounding whitespace when the password is otherwise valid', () => {
    const password = `  ${'a'.repeat(15)}  `;
    expect(getNewPasswordPolicyError(password)).toBeNull();
    expect(password).toBe(`  ${'a'.repeat(15)}  `);
  });
});
