import { Injectable, Logger } from '@nestjs/common';
import TelegramBot from 'node-telegram-bot-api';
import { PrismaService } from '../database/prisma.service';

// Keys stored in platform_settings
export const SETTING_ALERT_BOT_TOKEN = 'alert.telegram.bot_token';
export const SETTING_ALERT_CHAT_ID = 'alert.telegram.chat_id';

@Injectable()
export class PlatformSettingsService {
  private readonly logger = new Logger(PlatformSettingsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async get(key: string): Promise<string | null> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key } });
    return row?.value ?? null;
  }

  async set(key: string, value: string, updatedBy: string): Promise<void> {
    await this.prisma.platformSetting.upsert({
      where: { key },
      update: { value, updatedBy },
      create: { key, value, updatedBy },
    });
  }

  // Returns alert settings safe for the client:
  // - botTokenConfigured: boolean (never expose the actual token)
  // - chatId: shown as-is (not sensitive)
  async getAlertSettingsSafe(): Promise<{ botTokenConfigured: boolean; chatId: string | null }> {
    const [token, chatId] = await Promise.all([
      this.get(SETTING_ALERT_BOT_TOKEN),
      this.get(SETTING_ALERT_CHAT_ID),
    ]);
    return { botTokenConfigured: !!token, chatId };
  }

  // Detect the chat_id by calling getUpdates on the configured bot token.
  // Clears any existing webhook first (webhook and getUpdates are mutually exclusive).
  async detectChatId(): Promise<{ ok: boolean; chatId?: string; message: string }> {
    const token = await this.get(SETTING_ALERT_BOT_TOKEN);
    if (!token) {
      return { ok: false, message: 'Bot token not configured. Save the token first.' };
    }

    try {
      const bot = new TelegramBot(token, { polling: false });

      // Step 1: verify token via getMe
      const me = await bot.getMe();

      // Step 2: delete webhook so getUpdates works (idempotent — safe if no webhook set)
      await bot.deleteWebHook();

      // Step 3: fetch recent updates
      const updates = await bot.getUpdates({ limit: 20, timeout: 0 });

      if (updates.length === 0) {
        const botName = me.username ?? 'the bot';
        return {
          ok: false,
          message: `No messages found. Open Telegram, find @${botName} and send it any message, then click Detect again.`,
        };
      }

      // Take the most recent message with a chat
      const entry = [...updates].reverse().find((u) => u.message?.chat);
      const chat = entry?.message?.chat;
      if (!chat) {
        return { ok: false, message: 'Could not extract chat from updates.' };
      }

      const chatId = String(chat.id);
      const label = (chat as { title?: string; first_name?: string; type: string }).title
        ?? (chat as { title?: string; first_name?: string; type: string }).first_name
        ?? chat.type;
      return { ok: true, chatId, message: `Found: ${label} (${chatId})` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`detectChatId failed: ${msg}`);
      return { ok: false, message: `Network error: ${msg}` };
    }
  }

  // Send a test message via the configured alert bot.
  // Returns { ok, message } — never throws, always returns a result.
  async sendTestAlert(): Promise<{ ok: boolean; message: string }> {
    const [token, chatId] = await Promise.all([
      this.get(SETTING_ALERT_BOT_TOKEN),
      this.get(SETTING_ALERT_CHAT_ID),
    ]);

    if (!token || !chatId) {
      return { ok: false, message: 'Bot token or chat ID not configured.' };
    }

    try {
      const bot = new TelegramBot(token, { polling: false });
      await bot.sendMessage(
        chatId,
        '✅ <b>Toplegen alert bot test</b>\nThis is a test message from the internal portal. Alerts are working correctly.',
        { parse_mode: 'HTML' },
      );
      return { ok: true, message: 'Test message sent successfully.' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Alert test failed: ${msg}`);
      return { ok: false, message: `Network error: ${msg}` };
    }
  }
}
