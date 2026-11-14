const fetchMock = jest.fn();

jest.mock('@/lib/api', () => ({
  getServerApiUrl: () => 'http://api.test',
}));

import { POST } from './route';

describe('Telegram webhook BFF', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchMock;
  });

  it('forwards Telegram secret-token authentication to the API', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const request = new Request(
      'https://erp.example.test/api/messenger/webhook/telegram',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'telegram-webhook-secret',
        },
        body: JSON.stringify({ update_id: 42 }),
      },
    );

    await POST(request as never);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://api.test/messenger/webhook/telegram',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'telegram-webhook-secret',
        },
      }),
    );
  });
});
