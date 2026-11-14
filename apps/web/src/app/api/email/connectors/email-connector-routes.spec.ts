import { NextRequest } from 'next/server';
import { DELETE } from './[connectorId]/route';
import { POST } from './[connectorId]/grants/route';
import { POST as POST_HISTORY } from './[connectorId]/history/route';

const connectorId = '22222222-2222-4222-8222-222222222222';

describe('email connector mutation BFF', () => {
  const originalAppUrl = process.env.APP_URL;

  beforeEach(() => {
    process.env.APP_URL = 'https://delta.toplegen.test';
    global.fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });

  afterAll(() => {
    process.env.APP_URL = originalAppUrl;
  });

  it('blocks a cross-site grant before the API call', async () => {
    const request = mutationRequest('POST', 'https://evil.example', {
      subject: { roleCode: 'sales_manager' },
      canRead: true,
      canSend: true,
      canManage: false,
    });
    const response = await POST(request, {
      params: Promise.resolve({ connectorId }),
    });
    expect(response.status).toBe(403);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('forwards a same-origin JSON grant with the session bearer token', async () => {
    const request = mutationRequest('POST', 'https://delta.toplegen.test', {
      subject: { roleCode: 'sales_manager' },
      canRead: true,
      canSend: true,
      canManage: false,
    });
    const response = await POST(request, {
      params: Promise.resolve({ connectorId }),
    });
    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/email/connectors/${connectorId}/grants`),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer session-token' }),
      }),
    );
  });

  it('blocks a cross-site disconnect before the API call', async () => {
    const request = mutationRequest('DELETE', 'https://evil.example');
    const response = await DELETE(request, {
      params: Promise.resolve({ connectorId }),
    });
    expect(response.status).toBe(403);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('forwards an explicit same-origin history request', async () => {
    const request = mutationRequest('POST', 'https://delta.toplegen.test', {});
    const response = await POST_HISTORY(request, {
      params: Promise.resolve({ connectorId }),
    });
    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/email/connectors/${connectorId}/history`),
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

function mutationRequest(
  method: 'POST' | 'DELETE',
  origin: string,
  body?: Record<string, unknown>,
) {
  return new NextRequest(
    new Request(`https://delta.toplegen.test/api/email/connectors/${connectorId}`, {
      method,
      headers: {
        origin,
        host: 'delta.toplegen.test',
        'x-forwarded-proto': 'https',
        'sec-fetch-site': origin === 'https://delta.toplegen.test' ? 'same-origin' : 'cross-site',
        ...(body ? { 'content-type': 'application/json' } : {}),
        cookie: 'toplegen_session=session-token',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}
