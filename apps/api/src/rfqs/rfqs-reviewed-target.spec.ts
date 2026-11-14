import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { canonicalReviewJson } from '../inbox/extraction/inbox-extraction-review-snapshot';
import { RfqsService } from './rfqs.service';

const actor = { id: 'reader', tenantId: 'tenant-a', roles: ['sales_manager'], permissions: ['rfq.read', 'companies.read'] } as AuthUser;

function harness(visible = true) {
  const saved = { id: 'rfq', updatedAt: new Date('2026-10-24T01:02:03Z'), receivedAt: new Date(),
    requesterCompanyId: 'company', sourceThread: null,
    lines: [{ id: 'line', lineNo: 1, quantity: new Prisma.Decimal('2'), targetPrice: new Prisma.Decimal('12.345678'),
      requestedDueDate: null, requestedText: 'Persisted line', productId: 'product', uomCode: 'pcs' }] };
  const prisma = { connectionEnabled: true, salesRfq: { findFirst: jest.fn(async (_query: any) => saved) },
    captureRecord: { findFirst: jest.fn().mockResolvedValue(null) },
    crmCompany: { findFirst: jest.fn(async (_query: any) => visible ? { id: 'company' } : null) } };
  const service = new RfqsService({} as never, prisma as never, {} as never, {} as never,
    { getTenantId: () => actor.tenantId } as never, {} as never);
  return { service, prisma, saved };
}

describe('reviewed RFQ append target GET projection', () => {
  it('uses persisted full ordered lines and exact timestamp, not the formatted workspace lines', async () => {
    const h = harness();
    const result = await h.service.getRfqWorkspace('rfq', actor);
    const hash = (value: unknown) => createHash('sha256').update(canonicalReviewJson(JSON.parse(JSON.stringify(value)))).digest('hex');
    expect(result.rfq.reviewedAppendTarget).toEqual({ id: 'rfq', updatedAt: h.saved.updatedAt.toISOString(),
      linesHash: hash(h.saved.lines), lineIds: ['line'] });
    expect(result.rfq.reviewedAppendTarget!.linesHash).not.toBe(hash(result.lines));
    expect(h.prisma.salesRfq.findFirst.mock.calls[0][0]).toMatchObject({ where: { id: 'rfq', tenantId: actor.tenantId },
      include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] } } });
    expect(h.prisma.crmCompany.findFirst.mock.calls[0][0].where).toEqual({ id: 'company', tenantId: actor.tenantId, managerUserId: actor.id });
  });

  it('does not expose target basis for an inaccessible CRM company', async () => {
    const h = harness(false);
    expect((await h.service.getRfqWorkspace('rfq', actor)).rfq).not.toHaveProperty('reviewedAppendTarget');
  });
});
