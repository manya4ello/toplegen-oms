jest.mock('server-only', () => ({}), { virtual: true });
import { NextResponse } from 'next/server';
import { loginRecoveryCookie, setLoginRecoveryCookie } from './login-recovery-cookie';

describe('private login recovery cookies', () => {
  const env = process.env;
  afterEach(() => { process.env = env; });
  it.each(['staff', 'portal'] as const)('%s cookie has a five-minute host-only lifetime and does not consume the body', async (realm) => {
    process.env = { ...env, NODE_ENV: 'development' };
    const response = NextResponse.json({ ok: true });
    setLoginRecoveryCookie(response, realm, 'fixture-grant');
    const header = response.headers.get('set-cookie')!;
    expect(header).toContain('Max-Age=300');
    expect(header).not.toMatch(/Secure|Domain=/);
    const req = new Request('http://web.test/api/session', { method: 'POST', headers: { cookie: header.split(';')[0] }, body: '{"password":"fixture"}' });
    expect(loginRecoveryCookie(req, realm).grant).toBe('fixture-grant');
    expect(await req.json()).toEqual({ password: 'fixture' });
    const cleared = loginRecoveryCookie(req, realm).clear(NextResponse.json({ ok: true }));
    expect(cleared.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(cleared.headers.get('set-cookie')).toContain('Expires=Thu, 01 Jan 1970');
  });
  it('does not mutate cookies when no matching grant was sent', () => {
    const request = new Request('https://web.test/api/session', { headers: { cookie: 'portal_login_recovery=fixture' } });
    const recovery = loginRecoveryCookie(request, 'staff');
    expect(recovery.grant).toBeUndefined();
    expect(recovery.clear(NextResponse.json({ ok: true })).headers.get('set-cookie')).toBeNull();
  });
});
