import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { ApiActionService } from '../ai/api-action.service';
import { ClaimsService } from '../claims/claims.service';
import { DEFAULT_CLAIMS } from '../claims/claims.seed';
import { CompaniesService } from '../companies/companies.service';
import { DEFAULT_COMPANIES } from '../companies/companies.seed';
import { ContractsService } from '../contracts/contracts.service';
import type { PrismaService } from '../database/prisma.service';
import { InboxOutcomeService } from '../inbox/inbox-outcome.service';
import { PortalService } from '../portal/portal.service';
import { DirectTradeRecordService } from '../procurement/direct-trade-record.service';
import { PublicApiController } from '../public-api/public-api.controller';
import { ReturnsService } from '../returns/returns.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { isKnownNoEffectFailure } from './idempotency-retention';
import { IdempotencyService } from './idempotency.service';

// BUG-241: every rejection marked with noIdempotencyEffect() must release the
// reserved Idempotency-Key, so a same-key retry reaches the real answer again
// instead of IDEMPOTENCY_KEY_IN_PROGRESS.
const tenantId = 'tenant-a';
const actor = {
  id: 'user-a', tenantId, login: 'user@example.test', displayName: 'User A',
  roles: ['system_admin'], permissions: ['quotation.approve', 'quotation.manage'],
} as AuthUser;
const tenantContext = { getTenantId: () => tenantId, run: (_tenant: string, fn: () => unknown) => fn() };

function memoryIdempotency() {
  return new IdempotencyService({ connectionEnabled: false } as PrismaService);
}

async function expectSameKeyRetryReachesRejection(
  idempotency: IdempotencyService,
  fn: () => Promise<unknown>,
  expected: Record<string, unknown>,
) {
  const context = { tenantId, userId: actor.id, key: 'retry-key', method: 'POST', path: '/bug-241', requestBody: {} };
  for (let attempt = 0; attempt < 2; attempt++) {
    const error = await idempotency.run(context, fn).then(() => undefined, (caught: unknown) => caught);
    expect(error).toMatchObject(expected);
    expect(isKnownNoEffectFailure(error)).toBe(true);
  }
}

describe('BUG-241 pre-effect rejections release the idempotency key', () => {
  describe('RFQs', () => {
    function rfqs(connectionEnabled = false) {
      return new RfqsService(
        {} as never, { connectionEnabled } as never, { recordEvent: jest.fn() } as never,
        {} as never, tenantContext as never, {} as never,
      );
    }

    it('rejects an invalid status before the write', async () => {
      const service = rfqs();
      await expectSameKeyRetryReachesRejection(memoryIdempotency(),
        () => service.updateStatus(randomUUID(), { status: 'not-a-status' } as never, actor), { status: 400 });
    });

    it('rejects append commands before the write', async () => {
      const service = rfqs();
      const command = { expectedLineCount: 0, lines: [{ requestedText: 'Part', quantity: 1, uom: 'pcs' }] };
      await expectSameKeyRetryReachesRejection(memoryIdempotency(),
        () => service.appendLines('not-a-uuid', command, actor, 'append-key'), { status: 400 });
      await expectSameKeyRetryReachesRejection(memoryIdempotency(),
        () => service.appendLines(randomUUID(), command, { ...actor, tenantId: 'other' }, 'append-key'), { status: 403 });
    });

    it('rejects participant commands before the transaction', async () => {
      await expectSameKeyRetryReachesRejection(memoryIdempotency(),
        () => rfqs(false).updateParticipants(randomUUID(), { expectedVersion: 0, participants: {} as never }, actor), { status: 409 });
      await expectSameKeyRetryReachesRejection(memoryIdempotency(),
        () => rfqs(true).updateParticipants(randomUUID(), { expectedVersion: -1, participants: {} as never }, actor), { status: 400 });
    });

    it('rejects a foreign-tenant thread intake before any read or write', async () => {
      const service = rfqs(true);
      await expectSameKeyRetryReachesRejection(memoryIdempotency(),
        () => service.createReviewedThreadInTransaction('thread-1', {} as never, { ...actor, tenantId: 'other' }, {} as never),
        { status: 403 });
    });

    it('marks an intake that still needs clarification', () => {
      let error: unknown;
      try {
        (rfqs() as unknown as { assertReadyIntake(preview: unknown): void })
          .assertReadyIntake({ status: 'needs_clarification', issues: [] });
      } catch (caught) { error = caught; }
      expect(error).toMatchObject({ response: { code: 'RFQ_INTAKE_NEEDS_CLARIFICATION' } });
      expect(isKnownNoEffectFailure(error)).toBe(true);
    });

    it('rejects a public RFQ create without a requester before capture', async () => {
      const idempotency = memoryIdempotency();
      const controller = new PublicApiController({} as never, {} as never, {} as never, idempotency);
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(controller.createRfq(actor, { lines: [] } as never, 'public-create'))
          .rejects.toMatchObject({ response: { code: 'COMPANY_ID_REQUIRED' } });
      }
    });

    it('rejects an AI confirmation whose prepared plan is not ready', async () => {
      const idempotency = memoryIdempotency();
      const service = new ApiActionService({} as never, {} as never, {} as never, idempotency);
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(service.confirmCreateRfq({ confirmed: true, lines: [] } as never, actor, 'ai-confirm'))
          .rejects.toMatchObject({ status: 409 });
      }
    });
  });

  it('company PATCH rejects missing companies and invalid patches before the write', async () => {
    const service = new CompaniesService({ connectionEnabled: false } as never, {} as never, tenantContext as never);
    const idempotency = memoryIdempotency();
    await expectSameKeyRetryReachesRejection(idempotency,
      () => service.updateCompany(randomUUID(), { notes: 'x' }, actor), { status: 404 });
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.updateCompany(DEFAULT_COMPANIES[0]!.company.id, {}, actor), { response: { code: 'COMPANY_UPDATE_EMPTY' } });
  });

  it('claim transitions reject missing claims, stale versions and illegal transitions before the write', async () => {
    const service = new ClaimsService(
      { connectionEnabled: false } as never, { recordEvent: jest.fn() } as never, {} as never,
      {} as never, tenantContext as never, {} as never,
    );
    const openClaim = DEFAULT_CLAIMS.find((entry) => entry.claim.status === 'open')!.claim;
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.reviewClaim(randomUUID(), {}, actor), { status: 404 });
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.reviewClaim(openClaim.id, { expectedUpdatedAt: '2000-01-01T00:00:00.000Z' }, actor),
      { response: { code: 'STALE_CLAIM_VERSION' } });
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.closeClaim(openClaim.id, {}, actor), { status: 400 });
  });

  it('contract create rejects tenant mismatch, invalid input and a missing company before the write', async () => {
    const tx = { crmCompany: { findFirst: jest.fn().mockResolvedValue(null) } };
    const prisma = { connectionEnabled: true, $transaction: jest.fn((fn: (client: unknown) => unknown) => fn(tx)) };
    const service = new ContractsService(prisma as never, tenantContext as never, {} as never);
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.create({} as never, { ...actor, tenantId: 'other' }), { status: 403 });
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.create({ number: 'C-1' } as never, actor), { status: 400 });
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.create({ companyId: randomUUID(), number: 'C-1', kind: 'sales' } as never, actor), { status: 404 });
  });

  it('return create rejects invalid input and a missing order before the write', async () => {
    const service = new ReturnsService(
      { connectionEnabled: false } as never, {} as never, {} as never, tenantContext as never,
      { getSalesOrderWorkspace: jest.fn().mockRejectedValue(new Error('missing')) } as never,
    );
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.createReturn({ lines: [] } as never, actor), { status: 400 });
    await expectSameKeyRetryReachesRejection(memoryIdempotency(),
      () => service.createReturn({ linkedOrderId: 'so-missing', lines: [{ productName: 'Part', quantity: 1 }] } as never, actor),
      { response: { message: 'Linked sales order not found' } });
  });

  describe('direct trade corrections', () => {
    function directTrade(existing: Record<string, unknown> | null) {
      const tx = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        procDirectTradeRecord: { findFirst: jest.fn().mockResolvedValue(existing) },
        authAuditEvent: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const prisma = { connectionEnabled: true, $transaction: jest.fn((fn: (client: unknown) => unknown) => fn(tx)) };
      return new DirectTradeRecordService(prisma as never, tenantContext as never, {} as never, memoryIdempotency());
    }
    const details = { expectedUpdatedAt: '2026-10-01T00:00:00.000Z', reason: 'Correct the reference', details: { purchaseReference: 'PO-1' } };

    it('rejects missing, read-only and changed records inside the transaction before the write', async () => {
      for (const [existing, expected] of [
        [null, { status: 404 }],
        [{ status: 'voided', updatedAt: new Date(details.expectedUpdatedAt) }, { response: { code: 'DIRECT_TRADE_READ_ONLY' } }],
        [{ status: 'recorded', updatedAt: new Date('2026-10-02T00:00:00.000Z') }, { response: { code: 'DIRECT_TRADE_CHANGED' } }],
      ] as const) {
        const service = directTrade(existing as never);
        for (let attempt = 0; attempt < 2; attempt++) {
          const error = await service.updateDetails(randomUUID(), details, actor, 'details-key').catch((caught: unknown) => caught);
          expect(error).toMatchObject(expected);
          expect(isKnownNoEffectFailure(error)).toBe(true);
        }
      }
    });

    it('rejects void and restore of a missing record before the write', async () => {
      const service = directTrade(null);
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(service.void(randomUUID(), { reason: 'Entered twice' }, actor, 'void-key')).rejects.toMatchObject({ status: 404 });
        await expect(service.restore(randomUUID(), { reason: 'Voided by mistake' }, actor, 'restore-key')).rejects.toMatchObject({ status: 404 });
      }
    });
  });

  it('inbox outcome rejects a database-less runtime before the transaction', async () => {
    const service = new InboxOutcomeService(
      { connectionEnabled: false } as never, tenantContext as never, memoryIdempotency(),
      { requireThreadCapabilities: jest.fn().mockResolvedValue(undefined) } as never, {} as never, {} as never, {} as never,
    );
    const input = { outcome: 'no_action_required', expectedVersion: '2026-10-01T00:00:00.000Z' } as never;
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(service.setOutcome('thread-1', input, actor, 'outcome-key'))
        .rejects.toMatchObject({ response: { code: 'INBOX_OUTCOME_DATABASE_REQUIRED' } });
    }
  });

  it('portal quotation decisions reject inaccessible quotations before the write', async () => {
    const service = new PortalService(
      { connectionEnabled: false } as never, {} as never, {} as never, {} as never, tenantContext as never, {} as never,
    );
    const principal = { activeTenantId: tenantId, portalUserId: 'portal-user', companyId: 'customer-a', email: 'buyer@example.test' } as never;
    for (const decide of [
      () => service.acceptQuotation('quotation-1', principal),
      () => service.declineQuotation('quotation-1', 'Too expensive', principal),
      () => service.requestDiscussion('quotation-1', 'Can you adjust delivery?', principal),
    ]) {
      await expectSameKeyRetryReachesRejection(memoryIdempotency(), decide, { status: 404 });
    }
  });
});
