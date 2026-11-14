import { TelegramAdapter } from './telegram.adapter';

describe('TelegramAdapter', () => {
  it('preserves connector, update, message and sender identities', async () => {
    const adapter = new TelegramAdapter(undefined, 'connector-42');

    const result = await adapter.processWebhookUpdate({
      update_id: 1001,
      message: {
        message_id: 77,
        date: 1_700_000_000,
        chat: { id: -55, type: 'group' },
        from: {
          id: 88,
          is_bot: false,
          first_name: 'Ada',
          language_code: 'he-IL',
        },
        text: 'Need a quote',
      },
    });

    expect(result).toMatchObject({
      connectorId: 'connector-42',
      externalUpdateId: '1001',
      externalMessageId: '77',
      externalSenderId: '88',
      senderLanguageCode: 'he-IL',
      channelId: '-55',
      contentType: 'text',
      text: 'Need a quote',
    });
    expect(result?.receivedAt).toBe(
      new Date(1_700_000_000 * 1000).toISOString(),
    );
  });

  it('returns a visible outcome for unsupported non-text messages', async () => {
    const adapter = new TelegramAdapter(undefined, 'connector-42');

    const result = await adapter.processWebhookUpdate({
      update_id: 1002,
      message: {
        message_id: 78,
        date: 1_700_000_001,
        chat: { id: 55, type: 'private' },
        from: { id: 89, is_bot: false, first_name: 'Grace' },
        sticker: { file_id: 'sticker-1' },
      },
    });

    expect(result).toMatchObject({
      externalUpdateId: '1002',
      externalMessageId: '78',
      contentType: 'unsupported',
      text: '[Telegram unsupported message]',
      isCommand: false,
    });
  });

  it('preserves provider evidence for configured photo, voice, and file inputs', async () => {
    const adapter = new TelegramAdapter(undefined, 'connector-42');

    const [photo, voice, document] = await Promise.all([
      adapter.processWebhookUpdate({
        update_id: 2001,
        message: {
          message_id: 81,
          date: 1_700_000_010,
          chat: { id: 55, type: 'private' },
          from: { id: 89, is_bot: false, first_name: 'Grace' },
          photo: [
            {
              file_id: 'small',
              file_unique_id: 'small-u',
              width: 90,
              height: 90,
            },
            {
              file_id: 'large',
              file_unique_id: 'large-u',
              width: 1280,
              height: 720,
              file_size: 4567,
            },
          ],
          caption: 'Packing photo',
        },
      }),
      adapter.processWebhookUpdate({
        update_id: 2002,
        message: {
          message_id: 82,
          date: 1_700_000_011,
          chat: { id: 55, type: 'private' },
          from: { id: 89, is_bot: false, first_name: 'Grace' },
          voice: {
            file_id: 'voice-1',
            file_unique_id: 'voice-u',
            duration: 14,
            mime_type: 'audio/ogg',
            file_size: 3210,
          },
        },
      }),
      adapter.processWebhookUpdate({
        update_id: 2003,
        message: {
          message_id: 83,
          date: 1_700_000_012,
          chat: { id: 55, type: 'private' },
          from: { id: 89, is_bot: false, first_name: 'Grace' },
          document: {
            file_id: 'doc-1',
            file_unique_id: 'doc-u',
            file_name: 'packing-list.pdf',
            mime_type: 'application/pdf',
            file_size: 6789,
          },
        },
      }),
    ]);

    expect(photo).toMatchObject({
      contentType: 'photo',
      contentMetadata: {
        fileId: 'large',
        fileUniqueId: 'large-u',
        fileSize: 4567,
        width: 1280,
        height: 720,
      },
    });
    expect(voice).toMatchObject({
      contentType: 'voice',
      contentMetadata: {
        fileId: 'voice-1',
        fileUniqueId: 'voice-u',
        fileSize: 3210,
        mimeType: 'audio/ogg',
        durationSeconds: 14,
      },
    });
    expect(document).toMatchObject({
      contentType: 'document',
      contentMetadata: {
        fileId: 'doc-1',
        fileUniqueId: 'doc-u',
        fileName: 'packing-list.pdf',
        mimeType: 'application/pdf',
        fileSize: 6789,
      },
    });
  });

  it('propagates provider failures instead of reporting a false successful send', async () => {
    const adapter = new TelegramAdapter(undefined, 'connector-42');
    const failure = new Error('telegram unavailable');
    (
      adapter as unknown as {
        bot: { sendMessage: jest.Mock };
      }
    ).bot = { sendMessage: jest.fn().mockRejectedValue(failure) };

    await expect(adapter.sendMessage('55', 'hello')).rejects.toBe(failure);
  });

  it('registers the webhook with Telegram secret-token authentication', async () => {
    const adapter = new TelegramAdapter(undefined, 'connector-42');
    const setWebHook = jest.fn().mockResolvedValue(true);
    (
      adapter as unknown as {
        bot: { setWebHook: jest.Mock };
      }
    ).bot = { setWebHook };

    await adapter.setWebhook(
      'https://erp.example.test/api/messenger/webhook/telegram',
      'telegram-webhook-secret',
    );

    expect(setWebHook).toHaveBeenCalledWith(
      'https://erp.example.test/api/messenger/webhook/telegram',
      expect.objectContaining({ secret_token: 'telegram-webhook-secret' }),
    );
  });
});
