import { NextRequest } from 'next/server';
import { POST } from './route';

it('forwards exact pending owner and key to the authenticated outcome lookup', async () => {
  const previous = process.env.APP_URL;
  const previousFetch = global.fetch;
  process.env.APP_URL = 'https://delta.toplegen.test';
  const upstream = jest.fn().mockResolvedValue(new Response('{"status":"pending","sent":[]}', { status: 200 }));
  global.fetch = upstream;
  try {
    const request = new NextRequest(new Request('https://delta.toplegen.test/api/shipments/shipment-1/notify-customer/outcome', {
      method: 'POST',
      headers: {
        origin: 'https://delta.toplegen.test', host: 'delta.toplegen.test',
        'x-forwarded-proto': 'https', 'sec-fetch-site': 'same-origin',
        'content-type': 'application/json', cookie: 'toplegen_session=session-token',
        'idempotency-key': 'exact-key',
        'x-shipment-notification-expected-tenant-id': 'tenant-a',
        'x-shipment-notification-expected-user-id': 'actor-a',
      },
      body: JSON.stringify({ channelIds: ['channel-a'], message: 'Exact message' }),
    }));
    const response = await POST(request, { params: Promise.resolve({ shipmentId: 'shipment-1' }) });
    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledWith(expect.stringContaining('/shipments/shipment-1/notify-customer/outcome'),
      expect.objectContaining({ headers: expect.objectContaining({
        Authorization: 'Bearer session-token', 'Idempotency-Key': 'exact-key',
        'X-Shipment-Notification-Expected-Tenant-Id': 'tenant-a',
        'X-Shipment-Notification-Expected-User-Id': 'actor-a',
      }) }));
  } finally {
    global.fetch = previousFetch;
    process.env.APP_URL = previous;
  }
});
