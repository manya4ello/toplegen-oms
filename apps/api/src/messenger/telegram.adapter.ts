import { Logger } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import type {
  IMessengerAdapter,
  IncomingMessengerMessage,
} from './messenger.interface';

export class TelegramAdapter implements IMessengerAdapter {
  readonly platform = 'telegram';

  private readonly logger = new Logger(TelegramAdapter.name);
  private bot: TelegramBot | null = null;

  constructor(
    token: string | undefined,
    private readonly connectorId = 'telegram:env',
  ) {
    if (!token) {
      this.logger.warn('TELEGRAM_BOT_TOKEN not set — running as stub');
      return;
    }
    this.bot = new TelegramBot(token, {
      polling: false,
      request: { timeout: 15_000 } as TelegramBot.ConstructorOptions['request'],
    });
  }

  async sendMessage(
    channelId: string,
    text: string,
    options?: { parseMode?: 'HTML' | 'Markdown' },
  ): Promise<void> {
    if (!this.bot) {
      this.logger.warn(`[stub] sendMessage to ${channelId}: ${text}`);
      return;
    }
    try {
      await this.bot.sendMessage(channelId, text, {
        parse_mode: options?.parseMode,
      });
    } catch (err) {
      this.logger.error(
        `sendMessage failed for channelId=${channelId}: ${String(err)}`,
      );
      throw err;
    }
  }

  async getIdentity(): Promise<{ id: string; username: string }> {
    if (!this.bot) throw new Error('Telegram bot is not configured');
    const me = await this.bot.getMe();
    if (!me.is_bot || !me.username) throw new Error('Telegram bot identity unavailable');
    return { id: String(me.id), username: me.username };
  }

  async setWebhook(url: string, secretToken: string): Promise<void> {
    if (!this.bot) {
      this.logger.warn(`[stub] setWebhook: ${url}`);
      return;
    }
    await this.bot.setWebHook(url, {
      secret_token: secretToken,
      allowed_updates: ['message'],
    });
    this.logger.log(`Telegram webhook set: ${url}`);
  }

  async processWebhookUpdate(
    payload: unknown,
  ): Promise<IncomingMessengerMessage | null> {
    const update = payload as TelegramBot.Update;
    const message = update?.message;

    if (!message) {
      return null;
    }

    const contentType = message.text
      ? 'text'
      : message.photo
        ? 'photo'
        : message.voice
          ? 'voice'
          : message.document
            ? 'document'
            : 'unsupported';
    const text =
      message.text ?? message.caption ?? `[Telegram ${contentType} message]`;
    const contentMetadata = (() => {
      if (message.photo?.length) {
        const photo = message.photo[message.photo.length - 1]!;
        return {
          fileId: photo.file_id,
          fileUniqueId: photo.file_unique_id ?? null,
          fileSize: photo.file_size ?? null,
          width: photo.width,
          height: photo.height,
        };
      }
      if (message.voice) {
        return {
          fileId: message.voice.file_id,
          fileUniqueId: message.voice.file_unique_id ?? null,
          mimeType: message.voice.mime_type ?? null,
          fileSize: message.voice.file_size ?? null,
          durationSeconds: message.voice.duration,
        };
      }
      if (message.document) {
        return {
          fileId: message.document.file_id,
          fileUniqueId: message.document.file_unique_id ?? null,
          fileName: message.document.file_name ?? null,
          mimeType: message.document.mime_type ?? null,
          fileSize: message.document.file_size ?? null,
        };
      }
      return null;
    })();
    const chatId = String(message.chat.id);
    const senderName =
      [message.from?.first_name, message.from?.last_name]
        .filter(Boolean)
        .join(' ') ||
      message.from?.username ||
      chatId;

    let isCommand = false;
    let command: string | undefined;
    let commandArgs: string | undefined;

    if (text.startsWith('/')) {
      isCommand = true;
      const parts = text.split(/\s+/);
      command = (parts[0] ?? '').slice(1).toLowerCase();
      commandArgs = parts.slice(1).join(' ') || undefined;
    }

    return {
      platform: 'telegram',
      connectorId: this.connectorId,
      channelId: chatId,
      externalUpdateId: String(update.update_id),
      externalMessageId: String(message.message_id),
      externalSenderId:
        message.from?.id == null ? null : String(message.from.id),
      senderLanguageCode: message.from?.language_code ?? null,
      senderName,
      text,
      contentType,
      contentMetadata,
      isCommand,
      command,
      commandArgs,
      receivedAt: new Date(message.date * 1000).toISOString(),
    };
  }
}
