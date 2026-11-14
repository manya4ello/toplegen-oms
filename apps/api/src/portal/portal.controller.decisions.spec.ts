import { BadRequestException } from '@nestjs/common';
import {
  PortalController,
  PortalPublicApiController,
} from './portal.controller';
import type { PortalPrincipal } from './portal-auth.service';

const principal: PortalPrincipal = {
  portalUserId: '11111111-1111-4111-8111-111111111111',
  activeTenantId: '22222222-2222-4222-8222-222222222222',
  allTenantIds: ['22222222-2222-4222-8222-222222222222'],
  companyId: '33333333-3333-4333-8333-333333333333',
  companyName: 'Customer A',
  canPlaceOrders: true,
  name: 'Portal User',
  email: 'portal@example.test',
  lang: 'en',
};

describe('Portal quotation decision idempotency', () => {
  it('requires a key and binds the interactive accept decision to tenant, actor, path and body', async () => {
    const portalService = {
      acceptQuotation: jest.fn().mockResolvedValue({ ok: true }),
    };
    const portalIdempotency = {
      run: jest.fn(async (_request, execute: () => Promise<unknown>) => ({
        response: await execute(),
        replayed: false,
      })),
    };
    const controller = new PortalController(
      portalService as never,
      {} as never,
      portalIdempotency as never,
    );

    await expect(
      controller.acceptQuotation('quotation-1', principal, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.acceptQuotation('quotation-1', principal, 'decision-key'),
    ).resolves.toEqual({ ok: true });
    expect(portalIdempotency.run).toHaveBeenCalledWith(
      {
        tenantId: principal.activeTenantId,
        portalUserId: principal.portalUserId,
        key: 'decision-key',
        method: 'POST',
        path: '/portal/quotations/quotation-1/accept',
        requestBody: {},
      },
      expect.any(Function),
    );
  });

  it('returns an explicit replay marker for a public API discussion retry', async () => {
    const portalService = {
      requestDiscussion: jest.fn().mockResolvedValue({ ok: true }),
    };
    const portalIdempotency = {
      run: jest.fn(async (_request, execute: () => Promise<unknown>) => ({
        response: await execute(),
        replayed: true,
      })),
    };
    const controller = new PortalPublicApiController(
      portalService as never,
      portalIdempotency as never,
    );

    await expect(
      controller.discussQuotation(
        'quotation-1',
        { message: 'Please revise lead time' },
        principal,
        'discussion-key',
      ),
    ).resolves.toEqual({ ok: true, idempotentReplay: true });
    expect(portalIdempotency.run).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/portal/api/v1/quotations/quotation-1/discuss',
        requestBody: { message: 'Please revise lead time' },
      }),
      expect.any(Function),
    );
  });
});
