import { Injectable, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { encryptCredentials, decryptCredentials } from '../integrations/config/credentials.util';
import { TelegramAdapter } from './telegram.adapter';

export const telegramHash = (value: string) => createHash('sha256').update(value).digest('hex');
@Injectable()
export class TelegramBindingService {
  private readonly ready = new Map<string, number>();
  private readonly registrations = new Map<string, Promise<string>>();
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService) {}

  // Single writer for startup, configured reconnect and portal activation.
  async register(tenantId: string, token: string, create: boolean): Promise<string | null> {
    const existing = await this.context.run(tenantId, () => this.prisma.portalTelegramBinding.findUnique({ where: { tenantId } }));
    if (!existing && !create) return null;
    const pending = this.registrations.get(tenantId);
    if (pending) { await pending.catch(() => undefined); return this.register(tenantId, token, create); }
    const work = this.context.run(tenantId, () => this.registerCurrent(tenantId, token));
    this.registrations.set(tenantId, work);
    try { return await work; } catch (error) { if (error instanceof ConflictException) throw error; throw new ServiceUnavailableException('Telegram registration unavailable'); } finally { if (this.registrations.get(tenantId) === work) this.registrations.delete(tenantId); }
  }

  private async registerCurrent(tenantId: string, token: string): Promise<string> {
    this.ready.delete(tenantId);
    const base = process.env.TELEGRAM_WEBHOOK_URL;
    if (!base || !this.prisma.connectionEnabled) throw new ServiceUnavailableException('Telegram linking unavailable');
    const callback = new URL(base);
    if (callback.protocol !== 'https:' || !callback.pathname.replace(/\/$/, '').endsWith('/messenger/webhook/telegram')) throw new ServiceUnavailableException('HTTPS webhook required');
    await this.prisma.portalTelegramBinding.updateMany({ where: { tenantId }, data: { active: false } });
    const adapter = new TelegramAdapter(token);
    const bot = await adapter.getIdentity();
    const conflict = await this.context.runUnscoped(() => this.prisma.portalTelegramBinding.findUnique({ where: { botId: bot.id } }));
    if (conflict && conflict.tenantId !== tenantId) throw new ConflictException('Bot already assigned to another tenant');
    const old = await this.prisma.portalTelegramBinding.findUnique({ where: { tenantId } });
    const fingerprint = telegramHash(token);
    const changed = !old || old.tokenFingerprint !== fingerprint || old.botId !== bot.id;
    const secret = changed ? randomBytes(32).toString('base64url') : decryptCredentials<{ secret: string }>(old.secretCipher).secret;
    const binding = await this.prisma.$transaction(async tx => {
      // Shared lock order: binding then membership. Rotation fences confirmations.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`portal-telegram:${tenantId}`}, 0))`;
      const current = await tx.portalTelegramBinding.upsert({ where: { tenantId }, create: { tenantId, botId: bot.id, botUsername: bot.username, tokenFingerprint: fingerprint, secretCipher: encryptCredentials({ secret }), secretHash: telegramHash(secret) },
        update: { botId: bot.id, botUsername: bot.username, tokenFingerprint: fingerprint, secretCipher: encryptCredentials({ secret }), secretHash: telegramHash(secret), active: false, ...(changed ? { generation: { increment: 1 } } : {}) } });
      if (changed) await tx.portalTelegramChallenge.updateMany({ where: { tenantId, state: { in: ['pending', 'candidate'] } }, data: { state: 'revoked', terminalAt: new Date() } });
      return current;
    });
    callback.pathname = `${callback.pathname.replace(/\/$/, '')}/${binding.id}`; callback.search = ''; callback.hash = '';
    await adapter.setWebhook(callback.toString(), secret);
    await this.prisma.portalTelegramBinding.update({ where: { id: binding.id }, data: { active: true } });
    this.ready.set(tenantId, binding.generation);
    return callback.toString();
  }

  async current(tenantId: string) {
    return this.context.run(tenantId, async () => {
      const binding = await this.prisma.portalTelegramBinding.findUnique({ where: { tenantId } });
      if (!binding || !binding.active || this.ready.get(tenantId) !== binding.generation) return null;
      const connection = await this.prisma.messengerConnection.findUnique({ where: { tenantId_platform: { tenantId, platform: 'telegram' } } });
      if (!connection?.isActive || !connection.botToken) return null;
      let token: string | undefined;
      try { token = decryptCredentials<{ botToken: string }>(connection.botToken).botToken; } catch { return null; }
      if (!token || telegramHash(token) !== binding.tokenFingerprint) return null;
      return { binding, connectorId: connection.id, adapter: new TelegramAdapter(token, connection.id) };
    });
  }

  async activate(tenantId: string) {
    const connection = await this.context.run(tenantId, () => this.prisma.messengerConnection.findUnique({ where: { tenantId_platform: { tenantId, platform: 'telegram' } } }));
    if (!connection?.isActive || !connection.botToken) throw new ServiceUnavailableException('Telegram bot unavailable');
    const token = decryptCredentials<{ botToken: string }>(connection.botToken).botToken;
    if (!await this.current(tenantId)) await this.register(tenantId, token, true);
    const ready = await this.current(tenantId);
    if (!ready) throw new ServiceUnavailableException('Telegram registration unavailable');
    return ready;
  }

  async authenticate(id: string, secret?: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id) || !secret) return null;
    // Binding lookup is a system routing operation; tenant is derived only after secret validation.
    const binding = await this.context.runUnscoped(() => this.prisma.portalTelegramBinding.findUnique({ where: { id } }));
    if (!binding) return null;
    const actual = Buffer.from(telegramHash(secret)); const expected = Buffer.from(binding.secretHash);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const ready = await this.current(binding.tenantId);
    return ready?.binding.id === id && ready.binding.generation === binding.generation && ready.binding.secretHash === binding.secretHash ? ready : null;
  }
  async sendVerified(tenantId: string, membershipId: string, companyId: string, text: string) {
    const ready = await this.current(tenantId);
    if (!ready) return;
    await this.context.run(tenantId, () => this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`portal-telegram:${tenantId}`}, 0))`;
      await tx.$queryRaw`SELECT id FROM portal_user_tenants WHERE id = ${membershipId}::uuid AND "tenantId" = ${tenantId}::uuid FOR UPDATE`;
      const binding = await tx.portalTelegramBinding.findUnique({ where: { tenantId } });
      const member = await tx.portalUserTenant.findFirst({ where: { id: membershipId, tenantId, companyId, status: 'active', telegramBindingId: ready.binding.id, telegramBindingGeneration: ready.binding.generation, telegramVerifiedAt: { not: null } } });
      if (!binding?.active || binding.generation !== ready.binding.generation || !member?.telegramChatId) return;
      // Keep disconnect/suspension serialized with the bounded send so completion cannot be followed by a stale send.
      await ready.adapter.sendMessage(member.telegramChatId, text, { parseMode: 'HTML' });
    }, { timeout: 20000 }));
  }}
