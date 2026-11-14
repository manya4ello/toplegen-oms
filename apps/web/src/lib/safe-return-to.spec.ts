import { safeReturnTo } from './safe-return-to';

describe('safeReturnTo', () => {
  it('preserves a local OAuth authorization request', () => {
    expect(safeReturnTo('/oauth/authorize?client_id=one&state=two')).toBe(
      '/oauth/authorize?client_id=one&state=two',
    );
  });

  it.each([
    'https://attacker.example/path',
    '//attacker.example/path',
    '/\\attacker.example/path',
    'javascript:alert(1)',
    '',
  ])('rejects unsafe return target %s', (value) => {
    expect(safeReturnTo(value)).toBe('/app');
  });
});
