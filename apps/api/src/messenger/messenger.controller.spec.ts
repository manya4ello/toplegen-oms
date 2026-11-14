import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../auth/permissions.guard';
import { MessengerController } from './messenger.controller';

describe('MessengerController webhook retry semantics', () => {
  const originalSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = originalSecret;
  });

  it('propagates transient processing failures so Telegram receives non-2xx', async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = 'expected';
    const failure = new Error('database unavailable');
    const service = { processIncomingWebhook: jest.fn().mockRejectedValue(failure) };
    const controller = new MessengerController(service as never);

    await expect(controller.webhookTelegram({}, 'expected')).rejects.toBe(failure);
  });

  it('returns the durable processing disposition', async () => {
    process.env.TELEGRAM_WEBHOOK_SECRET = 'expected';
    const service = {
      processIncomingWebhook: jest.fn().mockResolvedValue({
        disposition: 'accepted',
        durable: true,
      }),
    };
    const controller = new MessengerController(service as never);

    await expect(controller.webhookTelegram({}, 'expected')).resolves.toEqual({
      ok: true,
      disposition: 'accepted',
      durable: true,
    });
  });

  it.each([undefined, 'wrong-secret'])(
    'rejects a spoofed webhook secret without invoking intake (%s)',
    async (providedSecret) => {
      process.env.TELEGRAM_WEBHOOK_SECRET = 'expected-secret';
      const service = { processIncomingWebhook: jest.fn() };
      const controller = new MessengerController(service as never);

      await expect(controller.webhookTelegram({}, providedSecret)).resolves.toEqual({
        ok: false,
      });
      expect(service.processIncomingWebhook).not.toHaveBeenCalled();
    },
  );
});

describe('MessengerController settings rights', () => {
  const guards = (target: object): string[] =>
    ((Reflect.getMetadata('__guards__', target) ?? []) as Array<{ name: string }>).map((g) => g.name);
  const decide = (handler: (...args: never[]) => unknown, permissions: string[]) =>
    new PermissionsGuard(new Reflector()).canActivate({
      getHandler: () => handler,
      getClass: () => MessengerController,
      switchToHttp: () => ({ getRequest: () => ({ user: { login: 'u', permissions, roles: [] }, method: 'GET', url: '/messenger' }) }),
    } as never);
  const proto = MessengerController.prototype;

  it.each(['getConnections', 'configureConnection', 'linkUser'] as const)(
    '%s is guarded by authentication and the permission check',
    (name) => {
      expect(guards(proto[name])).toEqual(['AuthGuard', 'PermissionsGuard']);
    },
  );

  it('a settings.read user may view connections but not connect a bot or link a user', () => {
    expect(decide(proto.getConnections, ['settings.read'])).toBe(true);
    for (const write of [proto.configureConnection, proto.linkUser]) {
      expect(() => decide(write, ['settings.read'])).toThrow(ForbiddenException);
      expect(decide(write, ['settings.read', 'settings.manage'])).toBe(true);
    }
  });

  it('a user without settings.read cannot even view connections', () => {
    expect(() => decide(proto.getConnections, ['settings.manage'])).toThrow(ForbiddenException);
  });
});
