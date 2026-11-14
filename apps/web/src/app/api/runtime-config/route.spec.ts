describe('runtime configuration route', () => {
  const original = process.env.TOPLEGEN_TURNSTILE_SITE_KEY;
  const originalSecret = process.env.TURNSTILE_SECRET_KEY;

  afterEach(() => {
    if (original === undefined) delete process.env.TOPLEGEN_TURNSTILE_SITE_KEY;
    else process.env.TOPLEGEN_TURNSTILE_SITE_KEY = original;
    if (originalSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = originalSecret;
    jest.resetModules();
  });

  it('returns only the public Turnstile site key', async () => {
    process.env.TOPLEGEN_TURNSTILE_SITE_KEY = 'public-site-key';
    process.env.TURNSTILE_SECRET_KEY = 'must-not-leak';
    const { GET } = await import('./route');

    const response = await GET();
    const body = await response.json();

    expect(body).toEqual({ turnstileSiteKey: 'public-site-key' });
    expect(JSON.stringify(body)).not.toContain('must-not-leak');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });
});
