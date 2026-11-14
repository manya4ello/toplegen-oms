import { PortalPublicApiController } from './portal.controller';
import type { PortalPrincipal } from './portal-auth.service';

const principal: PortalPrincipal = {
  portalUserId: 'portal-user-1',
  activeTenantId: 'tenant-1',
  allTenantIds: ['tenant-1'],
  companyId: 'company-1',
  companyName: 'Acme',
  canPlaceOrders: true,
  name: 'Ada Buyer',
  email: 'ada@example.com',
  lang: 'en',
};

describe('Portal public API capture provenance', () => {
  function harness() {
    const portal = {
      createRfq: jest.fn().mockResolvedValue({ id: 'rfq-1', rfqNo: 'PRF-1' }),
    };
    const idempotency = {
      run: jest.fn(async (_context: unknown, fn: () => unknown) => ({
        response: await fn(),
        replayed: false,
      })),
    };
    return {
      controller: new PortalPublicApiController(
        portal as never,
        idempotency as never,
      ),
      portal,
    };
  }

  const input = {
    lines: [{ requestedText: 'Widget', quantity: 1, uomCode: 'pcs' }],
  };

  it('accepts MCP provenance only from authenticated token metadata', async () => {
    const { controller, portal } = harness();

    await controller.createRfq(input, principal, 'submission-1', {
      portalAuthContext: {
        source: 'portal_api_token',
        tokenName: 'mcp:codex',
      },
    } as never);

    expect(portal.createRfq).toHaveBeenCalledWith(
      input,
      principal,
      'submission-1',
      'mcp',
    );
  });

  it('uses portal provenance for a portal session', async () => {
    const { controller, portal } = harness();

    await controller.createRfq(input, principal, 'submission-2', {
      portalAuthContext: { source: 'portal_session' },
    } as never);

    expect(portal.createRfq).toHaveBeenCalledWith(
      input,
      principal,
      'submission-2',
      'portal',
    );
  });
});
