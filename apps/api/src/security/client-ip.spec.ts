import { ForbiddenException } from '@nestjs/common';
import { normalizeClientIp, resolveClientIp, verifiedClientIp } from './client-ip';

const secret = 'a'.repeat(64);
function request(ip = '192.0.2.1', proof = secret) {
  return {
    rawHeaders: ['X-Auth-Client-IP', ip, 'X-Auth-Client-Proof', proof],
    socket: { remoteAddress: '::ffff:127.0.0.1' },
    ip: '198.51.100.99',
    headers: { 'x-forwarded-for': '198.51.100.99' },
  };
}
describe('verified API client identity', () => {
  const originalEnv = process.env;
  beforeEach(() => { process.env = { ...originalEnv, NODE_ENV: 'production', AUTH_CLIENT_IP_SECRET: secret }; });
  afterEach(() => { process.env = originalEnv; });

  it.each([
    ['192.0.2.1', '192.0.2.1'],
    ['2001:0DB8:0000:0:0:0:0:0001', '2001:db8::1'],
    ['::ffff:192.0.2.1', '192.0.2.1'],
    ['0:0:0:0:0:ffff:c000:0201', '192.0.2.1'],
  ])('canonicalizes %s', (input, expected) => {
    expect(normalizeClientIp(input)).toBe(expected);
  });
  it.each(['', ' 192.0.2.1', '192.0.2.1 ', '192.0.2.1:80',
    '[2001:db8::1]', '[2001:db8::1]:443', 'fe80::1%eth0', '127.1',
    '192.000.2.1', '192.0.2.1, 198.51.100.1', 'example.test'])(
    'rejects non-literal %s', (input) => expect(normalizeClientIp(input)).toBeNull(),
  );

  it('ignores all public forwarding headers and req.ip', () => {
    expect(resolveClientIp(request(), true)).toBe('192.0.2.1');
    expect(resolveClientIp({ ...request(), rawHeaders: [] })).toBe('127.0.0.1');
  });
  it.each(['x-auth-client-ip', 'x-auth-client-proof'])('rejects duplicate raw %s even if equal', (name) => {
    const req = request();
    req.rawHeaders.push(name, name.endsWith('ip') ? '192.0.2.1' : secret);
    expect(verifiedClientIp(req)).toBeNull();
    expect(() => resolveClientIp(req, true)).toThrow(ForbiddenException);
  });
  it.each(['', 'b'.repeat(64), 'A'.repeat(64), 'a'.repeat(63), secret + '\n', secret + ', ' + secret])(
    'rejects invalid proof %#', (proof) => expect(() => resolveClientIp(request('192.0.2.1', proof), true)).toThrow(ForbiddenException),
  );
  it.each(['', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), secret + '\n'])('rejects malformed installation secret %#', (value) => {
    process.env.AUTH_CLIENT_IP_SECRET = value;
    expect(verifiedClientIp(request('192.0.2.1', value))).toBeNull();
  });
  it('requires raw headers; parsed headers cannot hide duplicates', () => {
    expect(verifiedClientIp({ socket: request().socket })).toBeNull();
  });
  it.each(['development', 'test'])('explicit %s fallback uses only the socket', (mode) => {
    process.env.NODE_ENV = mode;
    expect(resolveClientIp({ ...request(), rawHeaders: [] }, true)).toBe('127.0.0.1');
  });
  it('never fabricates an address when the socket is unavailable', () => {
    process.env.NODE_ENV = 'test';
    expect(() => resolveClientIp({}, true)).toThrow(ForbiddenException);
  });
});
