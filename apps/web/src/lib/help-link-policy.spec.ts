import { getSafeHelpLinkHref } from './help-link-policy';

describe('help link destinations', () => {
  it.each([
    '/',
    '/app/help/manual?x=1&lang=ru#topic',
    '/app/заказы?q=שלום#раздел',
    'http://docs.example.com/manual?lang=ru#topic',
    'https://docs.example.com/manual',
    'HTTPS://docs.example.com/заказ?q=שלום#раздел',
  ])('preserves the original permitted destination %s', (href) => {
    expect(getSafeHelpLinkHref(href)).toBe(href);
  });

  it.each([
    '',
    '//attacker.invalid',
    '///attacker.invalid',
    '/\\attacker.invalid',
    'https://docs.invalid\\page',
    'JaVaScRiPt:alert%281%29',
    'data:text/html,unsafe',
    'file:///etc/passwd',
    'mailto:attacker@example.com',
    'blob:https://docs.example.com/id',
    'ftp://docs.example.com/manual',
    'app/help/manual',
    '#topic',
    '?lang=ru',
    'https://',
    'https://invalid host/manual',
    'https:docs.example.com/manual',
  ])('rejects unsupported destination %j', (href) => {
    expect(getSafeHelpLinkHref(href)).toBeNull();
  });

  it.each([
    ...Array.from({ length: 32 }, (_, index) => index),
    ...Array.from({ length: 33 }, (_, index) => 127 + index),
  ])('rejects control U+%i in local and HTTP destinations', (code) => {
    const control = String.fromCharCode(code);
    expect(getSafeHelpLinkHref(`/app/manual${control}page`)).toBeNull();
    expect(getSafeHelpLinkHref(`https://docs.invalid/${control}page`)).toBeNull();
  });
});
