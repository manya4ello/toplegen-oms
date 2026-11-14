import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { hashPassword } from './auth.seed';
import { verifyLoginPassword } from './login-password-verification';

const currentPassword = 'fixture-current-password';
const currentHash = hashPassword(currentPassword);
const legacyPassword = '  short ';
const legacyHash = createHash('sha256').update(legacyPassword).digest('hex');
const lowCostPassword = 'synthetic-historical-password';
const lowCostHashes = Array.from({ length: 8 }, (_, index) => ({
  rounds: index + 4, hash: bcrypt.hashSync(lowCostPassword, index + 4),
}));
const highCostHash = bcrypt.hashSync(lowCostPassword, 13);

function observeCompletedBcrypt() {
  const hashes: string[] = [];
  const passwords: string[] = [];
  const realCompare = bcrypt.compareSync.bind(bcrypt);
  jest.spyOn(bcrypt, 'compareSync').mockImplementation((password, hash) => {
    const result = realCompare(password, hash);
    passwords.push(password);
    hashes.push(hash);
    return result;
  });
  return { hashes, passwords, realCompare };
}

describe('verifyLoginPassword', () => {
  afterEach(() => jest.restoreAllMocks());

  it('completes one real cost-12 comparison before returning false without a candidate', () => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword('wrong')).toBe(false);
    expect(work.hashes).toHaveLength(1);
    expect(work.hashes[0]).toMatch(/^\$2b\$12\$/);
    expect(bcrypt.getRounds(work.hashes[0]!)).toBe(12);
  });

  it('ignores a real dummy match when no candidate exists', () => {
    const work = observeCompletedBcrypt();
    const password = 'tenant-login-dummy-work-only';
    expect(verifyLoginPassword(password)).toBe(false);
    expect(work.hashes).toHaveLength(1);
    expect(work.realCompare(password, work.hashes[0]!)).toBe(true);
  });

  it.each([undefined, null, { password: currentPassword }, 123])(
    'completes dummy work and refuses malformed password %p without coercion',
    (password) => {
      const work = observeCompletedBcrypt();
      expect(verifyLoginPassword(password, currentHash)).toBe(false);
      expect(work.hashes).toHaveLength(1);
      expect(work.hashes[0]).toMatch(/^\$2b\$12\$/);
      expect(work.passwords).toEqual(['']);
    },
  );

  it('uses only the real bcrypt credential for a wrong current password', () => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword('wrong', currentHash)).toBe(false);
    expect(work.hashes).toEqual([currentHash]);
  });

  it('accepts a real bcrypt match without extra dummy work', () => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword(currentPassword, currentHash)).toBe(true);
    expect(work.hashes).toEqual([currentHash]);
  });

  it('pads a legacy SHA refusal with one completed cost-12 comparison', () => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword('wrong', legacyHash)).toBe(false);
    expect(work.hashes).toHaveLength(1);
    expect(work.hashes[0]).toMatch(/^\$2b\$12\$/);
  });

  it('accepts a short legacy value unchanged and refuses its trimmed value', () => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword(legacyPassword, legacyHash)).toBe(true);
    expect(work.hashes).toEqual([]);
    expect(verifyLoginPassword(legacyPassword.trim(), legacyHash)).toBe(false);
    expect(work.hashes).toHaveLength(1);
  });

  it.each(lowCostHashes)('completes real cost$rounds refusal plus cost12 work before returning false', ({ hash }) => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword('wrong-historical-password', hash)).toBe(false);
    expect(work.hashes).toHaveLength(2);
    expect(work.hashes[0]).toBe(hash);
    expect(bcrypt.getRounds(work.hashes[1]!)).toBe(12);
    expect(work.passwords).toEqual(['wrong-historical-password', 'wrong-historical-password']);
  });

  it.each([
    '$2a$', '$2b$12$short', `$2a$00$${'a'.repeat(53)}`, `$2b$12$${'!'.repeat(53)}`,
  ])('completes cost12 work and returns false for malformed bcrypt %p', (hash) => {
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword('wrong-malformed-password', hash)).toBe(false);
    expect(work.hashes.length).toBeGreaterThanOrEqual(1);
    expect(work.hashes[work.hashes.length - 1]).toMatch(/^\$2b\$12\$/);
    expect(bcrypt.getRounds(work.hashes[work.hashes.length - 1]!)).toBe(12);
  });

  it.each([
    { rounds: 4, hash: lowCostHashes[0]!.hash }, { rounds: 13, hash: highCostHash },
  ])('keeps a genuine cost$rounds success with only its real comparison and no rehash', ({ hash }) => {
    const hashWork = jest.spyOn(bcrypt, 'hashSync');
    const work = observeCompletedBcrypt();
    expect(verifyLoginPassword(lowCostPassword, hash)).toBe(true);
    expect(work.hashes).toEqual([hash]);
    expect(hashWork).not.toHaveBeenCalled();
  });

  it('ignores a genuine synthetic match after a wrong low-cost candidate comparison', () => {
    const work = observeCompletedBcrypt();
    const password = 'tenant-login-dummy-work-only';
    expect(verifyLoginPassword(password, lowCostHashes[0]!.hash)).toBe(false);
    expect(work.hashes).toHaveLength(2);
    expect(work.realCompare(password, work.hashes[1]!)).toBe(true);
  });
});
