import type {
  CreateSourcingInquiriesResult,
  EligibleDemandSuppliersResult,
} from '@/lib/domain';
import {
  buildDemandInquirySelections,
  demandCoverage,
  keepDemandSourcingOperationKey,
  loadDemandSourcingEligibility,
  submitDemandSourcingInquiries,
} from './demand-group-sourcing-panel';

const selection = {
  'supplier-b': ['item-2'],
  'supplier-a': ['item-2', 'item-1'],
};

const eligibility: EligibleDemandSuppliersResult = {
  demandGroupId: 'group/1',
  demandGroupLabel: 'Demand for SO-001',
  sourceSalesOrderId: 'sales-order-1',
  sourceSalesOrderNo: 'SO-001',
  readiness: 'ready',
  activeCycle: null,
  lines: [
    {
      demandItemId: 'item-1',
      productId: 'product-1',
      requestedText: 'Bearing A',
      quantity: 10,
      uom: 'pcs',
      dueDate: null,
      blockers: [],
      candidates: [],
    },
    {
      demandItemId: 'item-2',
      productId: 'product-2',
      requestedText: 'Bearing B',
      quantity: 5,
      uom: 'pcs',
      dueDate: null,
      blockers: [],
      candidates: [],
    },
  ],
};

const created: CreateSourcingInquiriesResult = {
  operationId: 'operation-1',
  demandGroupId: 'group/1',
  inquiries: [
    {
      inquiryId: 'inquiry-1',
      inquiryNo: 'INQ-001',
      supplierCompanyId: 'supplier-a',
      linesCount: 2,
      status: 'draft',
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('sales-order demand sourcing panel contract', () => {
  it('loads encoded demand-group eligibility through the panel endpoint', async () => {
    const request = jest.fn().mockResolvedValue(jsonResponse(eligibility));

    await expect(
      loadDemandSourcingEligibility('group/1', request),
    ).resolves.toEqual(eligibility);
    expect(request).toHaveBeenCalledWith(
      '/api/proxy/procurement/demand-groups/group%2F1/eligible-suppliers',
      { credentials: 'include' },
    );
  });

  it('keeps submit disabled until selection covers every open demand line', () => {
    expect(demandCoverage(eligibility, {})).toEqual({
      count: 0,
      total: 2,
      complete: false,
    });
    expect(
      demandCoverage(eligibility, { 'supplier-a': ['item-1'] }),
    ).toEqual({ count: 1, total: 2, complete: false });
    expect(demandCoverage(eligibility, selection)).toEqual({
      count: 2,
      total: 2,
      complete: true,
    });
    expect(buildDemandInquirySelections(selection)).toEqual([
      {
        supplierCompanyId: 'supplier-a',
        demandItemIds: ['item-1', 'item-2'],
      },
      { supplierCompanyId: 'supplier-b', demandItemIds: ['item-2'] },
    ]);
  });

  it('returns created inquiries after a successful panel submission', async () => {
    const request = jest.fn().mockResolvedValue(jsonResponse(created));

    await expect(
      submitDemandSourcingInquiries({
        demandGroupId: 'group/1',
        selection,
        idempotencyKey: 'key-1',
        request,
      }),
    ).resolves.toEqual({ kind: 'created', result: created });
    expect(request).toHaveBeenCalledWith(
      '/api/proxy/procurement/demand-groups/group%2F1/inquiries',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'Idempotency-Key': 'key-1' }),
        body: JSON.stringify({
          selections: buildDemandInquirySelections(selection),
        }),
      }),
    );
  });

  it('preserves the same operation key for an actionable POST retry', async () => {
    const createKey = jest
      .fn()
      .mockReturnValueOnce('stable-key')
      .mockReturnValueOnce('rotated-key');
    const request = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({ message: 'temporary' }, 503))
      .mockResolvedValueOnce(jsonResponse(created));
    const firstKey = keepDemandSourcingOperationKey(null, createKey);

    await expect(
      submitDemandSourcingInquiries({
        demandGroupId: 'group-1',
        selection,
        idempotencyKey: firstKey,
        request,
      }),
    ).rejects.toThrow('Create inquiries failed (503)');

    const retryKey = keepDemandSourcingOperationKey(firstKey, createKey);
    await expect(
      submitDemandSourcingInquiries({
        demandGroupId: 'group-1',
        selection,
        idempotencyKey: retryKey,
        request,
      }),
    ).resolves.toEqual({ kind: 'created', result: created });

    expect(retryKey).toBe(firstKey);
    expect(createKey).toHaveBeenCalledTimes(1);
    expect(
      request.mock.calls.map(([, init]) =>
        (init?.headers as Record<string, string>)['Idempotency-Key'],
      ),
    ).toEqual(['stable-key', 'stable-key']);
  });

  it('recovers a competing active cycle instead of claiming creation failed', async () => {
    const recovered = {
      ...eligibility,
      activeCycle: {
        demandGroupId: eligibility.demandGroupId,
        inquiries: [
          {
            inquiryId: 'inquiry-race',
            inquiryNo: 'INQ-RACE',
            supplierCompanyId: 'supplier-a',
            supplierCompanyName: 'Supplier A',
            linesCount: 2,
            status: 'draft',
          },
        ],
      },
    };
    const request = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ message: { code: 'DEMAND_ALREADY_ROUTED' } }, 409),
      )
      .mockResolvedValueOnce(jsonResponse(recovered));
    const onRecovering = jest.fn();

    await expect(
      submitDemandSourcingInquiries({
        demandGroupId: 'group-1',
        selection,
        idempotencyKey: 'race-key',
        request,
        onRecovering,
      }),
    ).resolves.toEqual({
      kind: 'active-cycle',
      eligibility: recovered,
    });
    expect(onRecovering).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenNthCalledWith(
      2,
      '/api/proxy/procurement/demand-groups/group-1/eligible-suppliers',
      { credentials: 'include' },
    );
  });
});
