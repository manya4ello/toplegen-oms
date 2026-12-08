import { IdempotencyService } from '../common/idempotency.service';
import type { PrismaService } from '../database/prisma.service';
import { RfqsService } from './rfqs.service';
import type { LinkedQuotationSummary, UpdateRfqRequest } from './rfqs.types';

const actor = {
  id: 'sales-user',
  login: 'sales@example.com',
  displayName: 'Sales User',
  tenantId: 'tenant-a',
  permissions: ['rfq.write'],
} as never;

async function fixture() {
  const persisted: Record<string, unknown> = {
    dealerCompanyName: null,
    endCustomerCompanyName: null,
  };
  const updateMany = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
    Object.assign(persisted, data);
    return { count: 1 };
  });
  const prisma = { connectionEnabled: false, salesRfq: { updateMany } };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const handoffs = { createHandoff: jest.fn().mockResolvedValue(undefined) };
  const service = new RfqsService(
    {} as never,
    prisma as never,
    audit as never,
    {} as never,
    { getTenantId: () => 'tenant-a' } as never,
    handoffs as never,
  );
  const created = await service.createManual(
    {
      requesterCompanyId: 'customer-a',
      requesterCompanyName: 'Customer A',
      responsibleUser: 'Sales User',
      lines: [{ requestedText: 'Widget', quantity: 1, uom: 'pcs' }],
    },
    actor,
  );
  prisma.connectionEnabled = true;
  audit.recordEvent.mockClear();
  handoffs.createHandoff.mockClear();
  return { service, created, persisted, updateMany, audit, handoffs };
}

const names = {
  dealerCompanyName: 'Dealer A',
  endCustomerCompanyName: 'End customer A',
};

describe('RFQ metadata PATCH contract', () => {
  it('persists trimmed display names without changing the canonical requester', async () => {
    const f = await fixture();
    const updated = await f.service.updateRfq(f.created.rfq.id, {
      dealerCompanyName: '  Dealer A  ',
      endCustomerCompanyName: ' End customer A ',
    } as UpdateRfqRequest, actor);
    expect(updated.rfq).toMatchObject({ ...names, requesterCompanyId: 'customer-a' });
    expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: f.created.rfq.id, tenantId: 'tenant-a', participantsVersion: 0, piiRevision: 0 },
      data: expect.objectContaining(names),
    }));
    expect(f.audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'rfq.updated', detail: { changes: expect.arrayContaining([
        'dealer company → Dealer A', 'end customer company → End customer A',
      ]) },
    }));
  });

  it.each([null, '   '])('clears explicitly supplied names using %p and preserves omission', async (value) => {
    const f = await fixture();
    await f.service.updateRfq(f.created.rfq.id, names as unknown as UpdateRfqRequest, actor);
    f.updateMany.mockClear();
    const partial = await f.service.updateRfq(f.created.rfq.id, {
      dealerCompanyName: value,
    } as UpdateRfqRequest, actor);
    expect(partial.rfq).toMatchObject({ dealerCompanyName: null, endCustomerCompanyName: names.endCustomerCompanyName });
    expect(f.updateMany.mock.calls[0][0].data).not.toHaveProperty('endCustomerCompanyName');
    const cleared = await f.service.updateRfq(f.created.rfq.id, {
      endCustomerCompanyName: value,
    } as UpdateRfqRequest, actor);
    expect(cleared.rfq).toMatchObject({ dealerCompanyName: null, endCustomerCompanyName: null });
    f.updateMany.mockClear();
    await f.service.updateRfq(f.created.rfq.id, { notes: 'Other update' }, actor);
    expect(f.updateMany.mock.calls[0][0].data).not.toHaveProperty('dealerCompanyName');
    expect(f.updateMany.mock.calls[0][0].data).not.toHaveProperty('endCustomerCompanyName');
  });

  it.each([
    ['dealerCompanyName', 42], ['endCustomerCompanyName', {}],
    ['responsibleUser', null], ['assignedPurchaser', false],
    ['targetResponseAt', []], ['incotermCode', 12], ['incotermPlace', {}],
    ['notes', false], ['nextAction', {}],
  ])('rejects invalid runtime type for %s before any side effect', async (field, value) => {
    const f = await fixture();
    const before = JSON.parse(JSON.stringify(f.created));
    await expect(f.service.updateRfq(f.created.rfq.id, {
      dealerCompanyName: 'Would change', responsibleUser: 'New owner', [field as string]: value,
    } as UpdateRfqRequest, actor)).rejects.toMatchObject({
      status: 400, response: { code: 'RFQ_PATCH_FIELD_INVALID', field },
    });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.audit.recordEvent).not.toHaveBeenCalled();
    expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
    expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);
  });

  it.each(['sourceThreadId', 'preferredSupplierCompanyId'])('rejects %s atomically with canonical recovery', async (field) => {
    const f = await fixture();
    const before = JSON.parse(JSON.stringify(f.created));
    const routes = field === 'sourceThreadId'
      ? [
          { method: 'POST', path: '/rfqs/from-thread/:threadId/preview' },
          { method: 'POST', path: '/rfqs/from-thread/:threadId/confirm' },
        ]
      : [
          { method: 'GET', path: `/procurement/rfqs/${f.created.rfq.id}/eligible-suppliers` },
          { method: 'POST', path: `/procurement/rfqs/${f.created.rfq.id}/inquiries` },
        ];
    await expect(f.service.updateRfq(f.created.rfq.id, {
      ...names, responsibleUser: 'New owner', [field]: 'unsupported-id',
    } as UpdateRfqRequest, actor)).rejects.toMatchObject({
      status: 400, response: { code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field, recovery: { routes } },
    });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.audit.recordEvent).not.toHaveBeenCalled();
    expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
    expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);
  });

  it('rejects an unknown key before applying supported metadata', async () => {
    const f = await fixture();
    const before = structuredClone(f.created);
    await expect(f.service.updateRfq(f.created.rfq.id, {
      dealerCompanyName: names.dealerCompanyName, clientHint: 'unsupported',
    } as UpdateRfqRequest, actor)).rejects.toMatchObject({
      status: 400, response: { code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'clientHint' },
    });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.audit.recordEvent).not.toHaveBeenCalled();
    expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
    expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);

    const updated = await f.service.updateRfq(f.created.rfq.id, {
      dealerCompanyName: names.dealerCompanyName,
    }, actor);
    expect(updated.rfq.dealerCompanyName).toBe(names.dealerCompanyName);
  });

  it.each(['requesterCompanyId', 'requesterContactId'])(
    'rejects unsupported %s with notes before any mutation or audit', async (field) => {
      const f = await fixture();
      const before = structuredClone(f.created);

      await expect(f.service.updateRfq(f.created.rfq.id, {
        notes: 'Must not save', responsibleUser: 'New owner', [field]: 'another-party',
      } as UpdateRfqRequest, actor)).rejects.toMatchObject({
        status: 400, response: { code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field },
      });

      expect(f.updateMany).not.toHaveBeenCalled();
      expect(f.persisted).toEqual({ dealerCompanyName: null, endCustomerCompanyName: null });
      expect(f.audit.recordEvent).not.toHaveBeenCalled();
      expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
      expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);
    },
  );

  it.each([[], null, 'replacement', {}, 42, false, undefined])(
    'BUG-232 rejects own lines=%p atomically, including service-only undefined', async (lines) => {
      const f = await fixture();
      const before = structuredClone(f.created);
      await expect(f.service.updateRfq(f.created.rfq.id, {
        notes: 'Must not save', responsibleUser: 'New owner', lines,
      } as UpdateRfqRequest, actor)).rejects.toMatchObject({
        status: 400, response: { code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'lines' },
      });
      expect(f.updateMany).not.toHaveBeenCalled();
      expect(f.audit.recordEvent).not.toHaveBeenCalled();
      expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
      expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);
    },
  );

  it('BUG-232 rejects a saved-line replacement with annotation and new-line-only recovery', async () => {
    const f = await fixture();
    const before = structuredClone(f.created);
    await expect(f.service.updateRfq(f.created.rfq.id, {
      notes: 'Must not save', responsibleUser: 'New owner',
      lines: [{ id: f.created.lines[0].id, requestedText: 'Changed part', quantity: 5, uom: 'kg' }],
    } as UpdateRfqRequest, actor)).rejects.toMatchObject({
      status: 400, response: {
        code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'lines',
        message: expect.stringMatching(/saved.*line.*unsupported/i),
        recovery: {
          message: expect.stringMatching(/notes.*nextAction.*annotation.*genuinely new.*expectedLineCount.*Idempotency-Key/i),
          routes: [{ method: 'POST', path: `/rfqs/${f.created.rfq.id}/lines` }],
        },
      },
    });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.audit.recordEvent).not.toHaveBeenCalled();
    expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
    expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);
  });

  it('BUG-232 rejects lines before entity lookup and still allows supported omitted-lines writes', async () => {
    const f = await fixture();
    await expect(f.service.updateRfq('missing-rfq', { lines: [] } as UpdateRfqRequest, actor))
      .rejects.toMatchObject({ status: 400, response: { code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'lines' } });
    expect(f.updateMany).not.toHaveBeenCalled();
    const updated = await f.service.updateRfq(f.created.rfq.id, {
      notes: '  Correction annotation  ', nextAction: '  Review request  ', responsibleUser: 'New owner',
    }, actor);
    expect(updated.rfq).toMatchObject({ notes: 'Correction annotation', nextAction: 'Review request',
      responsibleUser: 'New owner' });
    expect(updated.lines).toEqual(f.created.lines);
    expect(f.updateMany).toHaveBeenCalledTimes(1);
    expect(f.handoffs.createHandoff).toHaveBeenCalledTimes(1);
  });

  it('rejects a documentary link disguised as an RFQ metadata change', async () => {
    const f = await fixture();
    await expect(f.service.updateRfq(f.created.rfq.id, {
      notes: 'This mixed request must not write notes', linkedSalesOrderId: 'synthetic-order',
    } as UpdateRfqRequest, actor)).rejects.toMatchObject({
      status: 400, response: { code: 'RFQ_PATCH_FIELD_UNSUPPORTED', field: 'linkedSalesOrderId' },
    });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(f.audit.recordEvent).not.toHaveBeenCalled();
  });

  it.each(['failure', 'zero-row'])('leaves cache, audit and handoff unchanged on %s', async (outcome) => {
    const f = await fixture();
    const before = JSON.parse(JSON.stringify(f.created));
    if (outcome === 'failure') f.updateMany.mockRejectedValueOnce(new Error('write failed'));
    else f.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(f.service.updateRfq(f.created.rfq.id, {
      ...names, responsibleUser: 'New owner',
    } as UpdateRfqRequest, actor)).rejects.toThrow();
    expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);
    expect(f.audit.recordEvent).not.toHaveBeenCalled();
    expect(f.handoffs.createHandoff).not.toHaveBeenCalled();
  });

  it('preserves display metadata and existing summaries through status, manual and awarded links', async () => {
    const f = await fixture();
    await f.service.updateRfq(f.created.rfq.id, names as unknown as UpdateRfqRequest, actor);
    f.updateMany.mockClear();
    await f.service.updateStatus(f.created.rfq.id, { status: 'under_review' }, actor);
    const quotation: LinkedQuotationSummary = {
      id: 'quotation-manual', quotationNo: 'Q-MANUAL', status: 'draft', currentRevisionNo: 1,
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: f.created.rfq.id }]),
      salesRfq: {
        updateMany: f.updateMany,
        findFirst: jest.fn().mockResolvedValue({
          rfqNo: f.created.rfq.rfqNo, status: 'under_review', requesterCompanyId: 'customer-a',
          linkedQuotationsJson: [], timelineJson: f.created.timeline,
        }),
      },
    };
    const association = await f.service.persistManualQuotationLinkTx(
      tx as never, f.created.rfq.id, 'customer-a', quotation, new Date().toISOString(), 'Sales User',
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.salesRfq.findFirst.mock.invocationCallOrder[0]);
    await f.service.applyManualQuotationLinkToCache(f.created.rfq.id, association);
    const awarded = { ...quotation, id: 'quotation-awarded', quotationNo: 'Q-AWARDED' };
    const at = new Date().toISOString();
    await f.service.persistQuotationLinkTx(tx as never, f.created.rfq.id, awarded, at);
    await f.service.applyQuotationLinkToCache(f.created.rfq.id, awarded, at);
    for (const [args] of f.updateMany.mock.calls) {
      expect(args.data).not.toHaveProperty('dealerCompanyName');
      expect(args.data).not.toHaveProperty('endCustomerCompanyName');
    }
    expect(f.persisted).toMatchObject(names);
    const cached = await f.service.getRfqWorkspace(f.created.rfq.id);
    expect(cached.rfq).toMatchObject({ ...names, status: 'quoted' });
    expect(cached.linkedQuotations.map((item) => item.id)).toEqual(['quotation-awarded', 'quotation-manual']);
  });
});

// BUG-241: PATCH rejections raised before any write release the Idempotency-Key.
describe('RFQ PATCH pre-effect rejections and idempotency', () => {
  function patch(f: Awaited<ReturnType<typeof fixture>>, idempotency: IdempotencyService, body: Record<string, unknown>) {
    return idempotency.run(
      { tenantId: 'tenant-a', userId: 'sales-user', key: 'patch-key', method: 'PATCH', path: `/api/v1/rfqs/${f.created.rfq.id}`, requestBody: body },
      () => f.service.updateRfq(f.created.rfq.id, body as UpdateRfqRequest, actor),
    );
  }

  it.each([
    ['RFQ_PATCH_FIELD_UNSUPPORTED', { notes: 'Annotation', lines: [] }],
    ['RFQ_PATCH_FIELD_UNSUPPORTED', { notes: 'Annotation', sourceThreadId: 'thread-1' }],
    ['RFQ_PATCH_FIELD_UNSUPPORTED', { notes: 'Annotation', requesterCompanyId: 'another-company' }],
    ['RFQ_PATCH_FIELD_UNSUPPORTED', { notes: 'Annotation', requesterContactId: 'another-contact' }],
    ['RFQ_PATCH_FIELD_INVALID', { notes: 42 }],
    ['INCOTERM_CODE_INVALID', { notes: 'Annotation', incotermCode: 'NOT-A-TERM', incotermPlace: 'Haifa' }],
  ])('%s releases the key so the corrected same-key PATCH commits', async (code, rejected) => {
    const f = await fixture();
    const idempotency = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    const before = structuredClone(await f.service.getRfqWorkspace(f.created.rfq.id));

    await expect(patch(f, idempotency, rejected)).rejects.toMatchObject({ status: 400, response: { code } });
    expect(f.updateMany).not.toHaveBeenCalled();
    expect(await f.service.getRfqWorkspace(f.created.rfq.id)).toEqual(before);

    const corrected = await patch(f, idempotency, { notes: 'Annotation' });
    expect(corrected.replayed).toBe(false);
    expect(corrected.response.rfq.notes).toBe('Annotation');
    expect(f.updateMany).toHaveBeenCalledTimes(1);
  });

  it('participant-editor conflict releases the key', async () => {
    const f = await fixture();
    const idempotency = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    const cached = await f.service.getRfqWorkspace(f.created.rfq.id);
    (cached.rfq as { participants?: unknown }).participants = { pricingParty: { companyId: 'customer-a' } };

    await expect(patch(f, idempotency, { dealerCompanyName: 'Dealer A' })).rejects.toMatchObject({ status: 409 });
    expect(f.updateMany).not.toHaveBeenCalled();
    await expect(patch(f, idempotency, { notes: 'Annotation' })).resolves.toMatchObject({ replayed: false });
  });

  it('keeps the key reserved when the write outcome is unknown', async () => {
    const f = await fixture();
    const idempotency = new IdempotencyService({ connectionEnabled: false } as PrismaService);
    f.updateMany.mockRejectedValueOnce(new Error('write outcome unknown'));

    await expect(patch(f, idempotency, { notes: 'Annotation' })).rejects.toThrow('write outcome unknown');
    await expect(patch(f, idempotency, { notes: 'Annotation' })).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_IN_PROGRESS' },
    });
  });
});
