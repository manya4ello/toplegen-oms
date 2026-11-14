jest.mock('server-only', () => ({}), { virtual: true });
import { clientIpHeaders, normalizeClientIp } from './client-ip';
const secret = 'a'.repeat(64);
describe('web assertion boundary', () => {
  const originalEnv = process.env;
  beforeEach(() => { process.env = { ...originalEnv, AUTH_CLIENT_IP_SECRET: secret }; });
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

  function request(ip = '192.0.2.1', proof = secret) {
    return new Request('http://web.test', { headers: {
      'x-auth-client-ip': ip, 'x-auth-client-proof': proof,
      'x-forwarded-for': '198.51.100.1', 'x-real-ip': '198.51.100.2',
      forwarded: 'for=198.51.100.3',
    } });
  }
  it('constructs fresh assertion headers without public forwarding values', () => {
    expect(clientIpHeaders(request('::ffff:c000:201'))).toEqual({
      'X-Auth-Client-IP': '192.0.2.1', 'X-Auth-Client-Proof': secret,
    });
  });
  it.each(['x-auth-client-ip', 'x-auth-client-proof'])('rejects joined duplicate %s', (name) => {
    const req = request();
    req.headers.append(name, req.headers.get(name)!);
    expect(clientIpHeaders(req)).toBeNull();
  });
  it.each(['', 'A'.repeat(64), 'b'.repeat(64), 'a'.repeat(63)])('rejects invalid proof %#', (proof) => {
    expect(clientIpHeaders(request('192.0.2.1', proof))).toBeNull();
  });
  it.each(['', 'A'.repeat(64), 'a'.repeat(63), secret + '\n'])('rejects malformed installation secret %#', (value) => {
    process.env.AUTH_CLIENT_IP_SECRET = value;
    expect(clientIpHeaders(request('192.0.2.1', secret))).toBeNull();
  });
  it.each(['test', 'development', 'production'])('never invents a socket in %s', (mode) => {
    process.env.NODE_ENV = mode;
    expect(clientIpHeaders(new Request('http://web.test', { headers: { 'x-forwarded-for': '192.0.2.1' } }))).toBeNull();
  });
});
