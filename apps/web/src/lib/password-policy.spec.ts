import {
  getNewPasswordPolicyError,
  MAX_NEW_PASSWORD_UTF8_BYTES,
  MIN_NEW_PASSWORD_CODE_POINTS,
} from './password-policy';

describe('web new-password policy', () => {
  it('measures Unicode code points for minimum length', () => {
    expect(MIN_NEW_PASSWORD_CODE_POINTS).toBe(15);
    expect(getNewPasswordPolicyError('🔐'.repeat(15))).toBeNull();
    expect(getNewPasswordPolicyError('🔐'.repeat(14))).toBe('too-short');
  });

  it('enforces the bcrypt UTF-8 byte ceiling', () => {
    expect(MAX_NEW_PASSWORD_UTF8_BYTES).toBe(72);
    expect(getNewPasswordPolicyError('a'.repeat(72))).toBeNull();
    expect(getNewPasswordPolicyError('a'.repeat(73))).toBe('too-long');
    expect(getNewPasswordPolicyError('🔐'.repeat(18))).toBeNull();
    expect(getNewPasswordPolicyError('🔐'.repeat(19))).toBe('too-long');
  });

  it('rejects Unicode-whitespace-only values without trimming accepted passwords', () => {
    expect(getNewPasswordPolicyError(' \t\n\u2003'.repeat(4))).toBe('empty');
    expect(getNewPasswordPolicyError(`  ${'a'.repeat(15)}  `)).toBeNull();
  });
});
