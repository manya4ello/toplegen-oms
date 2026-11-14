import { Injectable, ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { lockPortalUserFence } from './portal-user-fence';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { TelegramBindingService, telegramHash } from '../messenger/telegram-binding.service';
import type { PortalPrincipal } from './portal-auth.service';

@Injectable()
export class PortalTelegramLinkService {
  constructor(private readonly prisma: PrismaService, private readonly context: TenantContextService, private readonly bindings: TelegramBindingService) {}
  private async locked<T>(p: Pick<PortalPrincipal, 'activeTenantId' | 'portalUserId'>, work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return this.context.run(p.activeTenantId, () => this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`portal-telegram:${p.activeTenantId}`}, 0))`;
      // Binding/send paths already take the tenant advisory lock first. Preserve
      // that order, then fence the global identity before any membership lock.
      if (!await lockPortalUserFence(tx, p.portalUserId)) throw new ForbiddenException('Active membership required');
      await tx.$queryRaw`SELECT id FROM portal_user_tenants WHERE "tenantId" = ${p.activeTenantId}::uuid AND "portalUserId" = ${p.portalUserId}::uuid FOR UPDATE`;
      const member = await tx.portalUserTenant.findUnique({ where: { portalUserId_tenantId: { portalUserId: p.portalUserId, tenantId: p.activeTenantId } } });
      if (!member || member.status !== 'active') throw new ForbiddenException('Active membership required');
      return work(tx);
    }));
  }
  async start(p: PortalPrincipal) {
    const ready = await this.bindings.activate(p.activeTenantId);
    const nonce = randomBytes(24).toString('base64url');
    const challenge = await this.locked(p, async tx => {
      const binding = await tx.portalTelegramBinding.findUnique({ where: { tenantId: p.activeTenantId } });
      if (!binding?.active || binding.generation !== ready.binding.generation) throw new ConflictException('Bot changed');
      await tx.portalTelegramChallenge.updateMany({ where: { tenantId: p.activeTenantId, portalUserId: p.portalUserId, state: { in: ['pending', 'candidate'] } }, data: { state: 'revoked', terminalAt: new Date() } });
      const member = await tx.portalUserTenant.findUniqueOrThrow({ where: { portalUserId_tenantId: { portalUserId: p.portalUserId, tenantId: p.activeTenantId } } });
      return tx.portalTelegramChallenge.create({ data: { membershipId: member.id, tenantId: p.activeTenantId, portalUserId: p.portalUserId, bindingId: binding.id, generation: binding.generation, nonceHash: telegramHash(nonce), expiresAt: new Date(Date.now() + 600000) } });
    });
    return { challengeId: challenge.id, expiresAt: challenge.expiresAt, url: `https://t.me/${ready.binding.botUsername}?start=portal_${nonce}` };
  }
  async status(p: PortalPrincipal) {
    const ready = await this.bindings.current(p.activeTenantId);
    return this.locked(p, async tx => {
      const member = await tx.portalUserTenant.findUniqueOrThrow({ where: { portalUserId_tenantId: { portalUserId: p.portalUserId, tenantId: p.activeTenantId } } });
      const connected = Boolean(ready && member.telegramVerifiedAt && member.telegramBindingId === ready.binding.id && member.telegramBindingGeneration === ready.binding.generation && member.telegramChatId);
      const challenge = await tx.portalTelegramChallenge.findFirst({ where: { tenantId: p.activeTenantId, portalUserId: p.portalUserId, state: { in: ['pending', 'candidate'] } }, orderBy: { createdAt: 'desc' } });
      const current = challenge && challenge.membershipId === member.id && ready && challenge.bindingId === ready.binding.id && challenge.generation === ready.binding.generation && challenge.expiresAt > new Date();
      return { available: Boolean(ready), connected, legacy: Boolean(member.telegramChatId && !connected), chatId: connected ? member.telegramChatId : null,
        challenge: current ? { id: challenge.id, state: challenge.state, candidateVersion: challenge.candidateVersion, expiresAt: challenge.expiresAt, candidate: challenge.state === 'candidate' ? { displayName: challenge.displayName, username: challenge.username, chatId: challenge.chatId, userId: challenge.userId } : null } : null,
        expired: Boolean(challenge && challenge.expiresAt <= new Date()) };
    });
  }
  async candidate(bindingId: string, secret: string | undefined, body: unknown) {
    const ready = await this.bindings.authenticate(bindingId, secret);
    if (!ready) throw new ForbiddenException('Invalid webhook binding');
    const update = body as { message?: { text?: unknown; chat?: { id?: unknown; type?: unknown }; from?: { id?: unknown; is_bot?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown } } };
    const message = update?.message;
    const text = typeof message?.text === 'string' ? message.text : '';
    const match = /^\/start(?:@[A-Za-z0-9_]+)?\s+portal_([A-Za-z0-9_-]{32})$/.exec(text);
    if (!match) return { handled: /^\/start(?:@[A-Za-z0-9_]+)?\s+portal_/.test(text), ready };
    const from = message?.from, chat = message?.chat;
    if (chat?.type !== 'private' || !Number.isSafeInteger(from?.id) || !Number.isSafeInteger(chat.id) || from?.is_bot || String(from?.id) !== String(chat.id)) throw new ForbiddenException('Private sender required');
    const nonce = match[1]; if (!nonce) throw new ForbiddenException('Invalid challenge');
    const challenge = await this.context.run(ready.binding.tenantId, () => this.prisma.portalTelegramChallenge.findUnique({ where: { nonceHash: telegramHash(nonce) } }));
    if (!challenge || challenge.bindingId !== ready.binding.id || challenge.generation !== ready.binding.generation) throw new ForbiddenException('Invalid challenge');
    await this.locked({ activeTenantId: challenge.tenantId, portalUserId: challenge.portalUserId }, async tx => {
      const binding = await tx.portalTelegramBinding.findUnique({ where: { id: ready.binding.id } });
      const current = await tx.portalTelegramChallenge.findUniqueOrThrow({ where: { id: challenge.id } });
      const member = await tx.portalUserTenant.findUniqueOrThrow({ where: { portalUserId_tenantId: { portalUserId: challenge.portalUserId, tenantId: challenge.tenantId } } });
      if (member.id !== challenge.membershipId || !binding?.active || binding.generation !== current.generation || current.expiresAt <= new Date()) throw new ConflictException('Challenge expired or revoked');
      if (current.state === 'candidate' && current.chatId === String(chat.id)) return;
      if (current.state !== 'pending') throw new ConflictException('Challenge already consumed');
      const name = [from?.first_name, from?.last_name].filter(value => typeof value === 'string').join(' ').slice(0, 200);
      await tx.portalTelegramChallenge.update({ where: { id: current.id }, data: { state: 'candidate', candidateVersion: { increment: 1 }, chatId: String(chat.id), userId: String(from?.id), displayName: name, username: typeof from?.username === 'string' ? from.username.slice(0, 100) : null } });
    });
    return { handled: true, ready };
  }
  async confirm(p: PortalPrincipal, id: string, version: number) {
    if (!/^[a-f0-9-]{36}$/i.test(id) || !Number.isSafeInteger(version) || version < 1) throw new ConflictException('Invalid candidate');
    const ready = await this.bindings.current(p.activeTenantId);
    if (!ready) throw new ServiceUnavailableException('Telegram unavailable');
    await this.locked(p, async tx => {
      const binding = await tx.portalTelegramBinding.findUnique({ where: { tenantId: p.activeTenantId } });
      const challenge = await tx.portalTelegramChallenge.findFirst({ where: { id, tenantId: p.activeTenantId, portalUserId: p.portalUserId } });
      const member = await tx.portalUserTenant.findUniqueOrThrow({ where: { portalUserId_tenantId: { portalUserId: p.portalUserId, tenantId: p.activeTenantId } } });
      if (!binding?.active || binding.generation !== ready.binding.generation || !challenge || challenge.membershipId !== member.id || challenge.bindingId !== binding.id || challenge.generation !== binding.generation || challenge.expiresAt <= new Date() || challenge.candidateVersion !== version || !challenge.chatId) throw new ConflictException('Candidate changed or expired');
      if (challenge.state !== 'candidate') throw new ConflictException('Challenge already consumed');
      await tx.portalTelegramChallenge.update({ where: { id }, data: { state: 'confirmed', terminalAt: new Date() } });
      await tx.portalUserTenant.update({ where: { portalUserId_tenantId: { portalUserId: p.portalUserId, tenantId: p.activeTenantId } }, data: { telegramChatId: challenge.chatId, telegramBindingId: binding.id, telegramBindingGeneration: binding.generation, telegramVerifiedAt: new Date() } });
    });
    return { ok: true };
  }
  async disconnect(p: PortalPrincipal) {
    await this.locked(p, async tx => {
      await tx.portalTelegramChallenge.updateMany({ where: { tenantId: p.activeTenantId, portalUserId: p.portalUserId, state: { in: ['pending', 'candidate', 'confirmed'] } }, data: { state: 'revoked', terminalAt: new Date() } });
      await tx.portalUserTenant.update({ where: { portalUserId_tenantId: { portalUserId: p.portalUserId, tenantId: p.activeTenantId } }, data: { telegramChatId: null, telegramBindingId: null, telegramBindingGeneration: null, telegramVerifiedAt: null } });
    });
    return { ok: true };
  }
}

