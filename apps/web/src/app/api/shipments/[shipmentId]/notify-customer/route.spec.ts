import { NextRequest } from 'next/server';
import { POST } from './route';

const shipmentId = '22222222-2222-4222-8222-222222222222';

describe('shipment email notification BFF', () => {
  const originalAppUrl = process.env.APP_URL;

  beforeEach(() => {
    process.env.APP_URL = 'https://delta.toplegen.test';
    global.fetch = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ sent: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });

  afterAll(() => {
    process.env.APP_URL = originalAppUrl;
  });

  it('blocks a cross-site send before the API call', async () => {
    const response = await POST(request('https://evil.example'), {
      params: Promise.resolve({ shipmentId }),
    });
    expect(response.status).toBe(403);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('forwards the explicit sender only from the canonical origin', async () => {
    const response = await POST(request('https://delta.toplegen.test'), {
      params: Promise.resolve({ shipmentId }),
    });
    expect(response.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/shipments/${shipmentId}/notify-customer`),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer session-token',
          'X-Shipment-Notification-Expected-Tenant-Id': 'tenant-a',
          'X-Shipment-Notification-Expected-User-Id': 'actor-a',
        }),
        body: expect.stringContaining('senderIdentityId'),
      }),
    );
  });
});

function request(origin: string) {
  return new NextRequest(
    new Request(`https://delta.toplegen.test/api/shipments/${shipmentId}/notify-customer`, {
      method: 'POST',
      headers: {
        origin,
        host: 'delta.toplegen.test',
        'x-forwarded-proto': 'https',
        'sec-fetch-site': origin === 'https://delta.toplegen.test' ? 'same-origin' : 'cross-site',
        'content-type': 'application/json',
        cookie: 'toplegen_session=session-token',
        'x-shipment-notification-expected-tenant-id': 'tenant-a',
        'x-shipment-notification-expected-user-id': 'actor-a',
      },
      body: JSON.stringify({
        channelIds: ['email-channel'],
        message: 'Shipment update',
        senderIdentityId: 'google:33333333-3333-4333-8333-333333333333',
      }),
    }),
  );
}
