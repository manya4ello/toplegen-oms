import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { CaptchaGuard } from './captcha.guard';
import { TurnstileService } from './turnstile.service';

/**
 * Unit tests for CaptchaGuard (FEAT-089).
 *
 * The guard reads the token from `body.captchaToken` then falls back to
 * the `x-captcha-token` header, then delegates to TurnstileService.verify.
 * We stub the service directly so the guard's contract is tested in
 * isolation from the Cloudflare HTTP call (covered in turnstile.service.spec).
 */
function makeContext(opts: {
  body?: Record<string, unknown>;
  headers?: Record<string, string | undefined>;
  ip?: string;
}): ExecutionContext {
  const req = {
    body: opts.body ?? {},
    headers: opts.headers ?? {},
    socket: { remoteAddress: opts.ip },
  };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('CaptchaGuard', () => {
  it('passes when TurnstileService.verify returns true', async () => {
    const turnstile = { verify: jest.fn().mockResolvedValue(true) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({ body: { captchaToken: 'tok' } });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(turnstile.verify).toHaveBeenCalledWith('tok', null);
  });

  it('throws ForbiddenException when TurnstileService.verify returns false', async () => {
    const turnstile = { verify: jest.fn().mockResolvedValue(false) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({ body: { captchaToken: 'bad' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reads token from x-captcha-token header when body has none', async () => {
    const turnstile = { verify: jest.fn().mockResolvedValue(true) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({ headers: { 'x-captcha-token': 'header-tok' }, ip: '1.2.3.4' });
    await guard.canActivate(ctx);
    expect(turnstile.verify).toHaveBeenCalledWith('header-tok', '1.2.3.4');
  });

  it('prefers body.captchaToken over the header when both are present', async () => {
    const turnstile = { verify: jest.fn().mockResolvedValue(true) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({
      body: { captchaToken: 'body-tok' },
      headers: { 'x-captcha-token': 'header-tok' },
    });
    await guard.canActivate(ctx);
    expect(turnstile.verify).toHaveBeenCalledWith('body-tok', null);
  });

  it('passes null token to verify when neither body nor header has one (lets service decide)', async () => {
    // When the secret is unset the service returns true for null tokens, so
    // the guard should still pass — we don't enforce a hard "must have token"
    // here. That keeps the no-op behaviour clean during dev/CI.
    const turnstile = { verify: jest.fn().mockResolvedValue(true) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({});
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(turnstile.verify).toHaveBeenCalledWith(null, null);
  });

  it('passes request IP to the verify call', async () => {
    const turnstile = { verify: jest.fn().mockResolvedValue(true) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({ body: { captchaToken: 'x' }, ip: '10.0.0.7' });
    await guard.canActivate(ctx);
    expect(turnstile.verify).toHaveBeenCalledWith('x', '10.0.0.7');
  });

  it('ignores non-string captchaToken on body', async () => {
    const turnstile = { verify: jest.fn().mockResolvedValue(true) } as unknown as TurnstileService;
    const guard = new CaptchaGuard(turnstile);
    const ctx = makeContext({ body: { captchaToken: 123 } });
    await guard.canActivate(ctx);
    expect(turnstile.verify).toHaveBeenCalledWith(null, null);
  });
});
