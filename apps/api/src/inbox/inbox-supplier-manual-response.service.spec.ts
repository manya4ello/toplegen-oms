/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { InboxSupplierOfferWorkflowService } from './inbox-supplier-offer-workflow.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const INQUIRY_ID = '33333333-3333-4333-8333-333333333333';
const RESPONSE_ID = '44444444-4444-4444-8444-444444444444';
const REVISION_ID = '55555555-5555-4555-8555-555555555555';
const LINE_ID = '66666666-6666-4666-8666-666666666666';

function actor(): AuthUser {
  return {
    id: ACTOR_ID,
    tenantId: TENANT_ID,
    login: 'buyer',
    displayName: 'Buyer',
    roles: ['procurement'],
    permissions: ['inbox.write', 'purchase_order.write'],
  };
}

describe('manual supplier response capture', () => {
  it('rejects a partial or null-mapped initial line snapshot before side effects', async () => {
    const responseCreate = jest.fn();
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      procSupplierResponseOperation: { findUnique: jest.fn(async () => null) },
      procSupplierResponse: {
        findUnique: jest.fn(async () => null),
        create: responseCreate,
      },
      procSupplierInquiry: {
        findFirst: jest.fn(async () => ({
          id: INQUIRY_ID,
          tenantId: TENANT_ID,
          inquiryNo: 'INQ-42',
          status: 'sent',
          lines: [
            { id: LINE_ID, lineNo: 1 },
            {
              id: '77777777-7777-4777-8777-777777777777',
              lineNo: 2,
            },
          ],
        })),
      },
    };
    const service = new InboxSupplierOfferWorkflowService(
      {
        connectionEnabled: true,
        $transaction: jest.fn(
          async (callback: (client: typeof tx) => unknown) => callback(tx),
        ),
      } as never,
      { getTenantId: () => TENANT_ID } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const rejected = await service
      .createManualResponse(
        INQUIRY_ID,
        {
          sourceChannel: 'phone',
          sourceOccurredAt: '2026-07-12T10:00:00.000Z',
          senderSnapshot: 'Supplier sales desk',
          attestationNote: 'Recorded during the supplier call.',
          responseText: 'Only one of two lines was recorded.',
          lines: [
            {
              inquiryLineId: null,
              disposition: 'unresolved',
              description: 'Unknown line',
              quotedQty: null,
              uom: null,
              unitPrice: null,
              currencyCode: null,
              leadTimeDays: null,
              moq: null,
              qtyMultiple: null,
              validUntil: null,
              alternativeProductId: null,
              supplierProductCode: null,
              supplierNote: null,
            },
          ],
        },
        actor(),
        'partial-manual-response',
      )
      .catch((error: unknown) => error as { getResponse: () => unknown });

    expect(rejected.getResponse()).toEqual(
      expect.objectContaining({
        code: 'SUPPLIER_RESPONSE_FULL_LINE_COVERAGE_REQUIRED',
      }),
    );
    expect(responseCreate).not.toHaveBeenCalled();
  });

  it('atomically creates attested evidence, an editable revision and controlled review work', async () => {
    const createdAt = new Date('2026-07-13T10:01:00.000Z');
    const inquiry = {
      id: INQUIRY_ID,
      tenantId: TENANT_ID,
      inquiryNo: 'INQ-42',
      supplierCompanyName: 'Supplier',
      status: 'sent',
      lines: [
        {
          id: LINE_ID,
          lineNo: 1,
          requestedText: 'Drill 10 mm',
          quantity: new Prisma.Decimal(10),
          uom: 'pcs',
          requestedDueDate: null,
          supplierProductCode: 'SUP-10',
        },
      ],
    };
    const responseCreate = jest.fn(async ({ data }: any) => ({
      id: RESPONSE_ID,
      ...data,
      createdAt,
    }));
    const evidenceCreate = jest.fn(async ({ data }: any) => ({
      id: '77777777-7777-4777-8777-777777777777',
      ...data,
    }));
    const revisionCreate = jest.fn(async ({ data }: any) => ({
      id: REVISION_ID,
      ...data,
      createdAt,
      validUntil: null,
      supersedesRevisionId: null,
      lines: data.lines.create.map((line: any, index: number) => ({
        id: `88888888-8888-4888-8888-${String(index + 1).padStart(12, '0')}`,
        ...line,
      })),
    }));
    const operationCreate = jest.fn(async () => ({}));
    const taskUpdate = jest.fn(async () => ({}));
    const taskEventCreate = jest.fn(async () => ({}));
    const tx = {
      $executeRaw: jest.fn(async () => 1),
      procSupplierInquiry: { findFirst: jest.fn(async () => inquiry) },
      procSupplierInquiryLine: { count: jest.fn(async () => 1) },
      procSupplierResponseOperation: {
        findUnique: jest.fn(async () => null),
        create: operationCreate,
      },
      procSupplierResponse: {
        create: responseCreate,
        findUnique: jest.fn(async () => null),
        findFirst: jest.fn(async () => ({
          id: RESPONSE_ID,
          evidenceManifestHash: 'sealed-manifest',
        })),
      },
      procSupplierResponseEvidenceArtifact: { create: evidenceCreate },
      procSupplierResponseRevision: { create: revisionCreate },
      catalogProduct: { count: jest.fn(async () => 0) },
      task: { findFirst: jest.fn(async () => null), update: taskUpdate },
      taskEvent: { create: taskEventCreate },
    };
    const prisma = {
      connectionEnabled: true,
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const ensureCaptureTask = jest.fn(async () => ({
      id: '99999999-9999-4999-8999-999999999999',
      status: 'open',
    }));
    const audit = {
      recordEventDurably: jest.fn(async () => ({ id: 'audit-1' })),
      rememberEvent: jest.fn(),
    };
    const service = new InboxSupplierOfferWorkflowService(
      prisma as never,
      { getTenantId: () => TENANT_ID } as never,
      {} as never,
      audit as never,
      {} as never,
      { ensureCaptureTask } as never,
      { reloadFromDb: jest.fn() } as never,
      {} as never,
    );

    const result = await (
      service as unknown as {
        createManualResponse: (
          inquiryId: string,
          body: Record<string, unknown>,
          actor: AuthUser,
          key: string,
        ) => Promise<any>;
      }
    ).createManualResponse(
      INQUIRY_ID,
      {
        sourceChannel: 'phone',
        sourceOccurredAt: '2026-07-12T10:00:00.000Z',
        senderSnapshot: 'Supplier sales desk',
        attestationNote: 'Recorded by buyer during the supplier call.',
        responseText: 'Quoted 10 pcs at USD 12, lead time 7 days.',
        currencyCode: 'USD',
        leadTimeDays: 7,
        lines: [
          {
            inquiryLineId: LINE_ID,
            disposition: 'quoted',
            description: 'Drill 10 mm',
            quotedQty: '10',
            uom: 'pcs',
            unitPrice: '12',
            currencyCode: 'USD',
            leadTimeDays: 7,
          },
        ],
      },
      actor(),
      'manual-response-1',
    );

    expect(result).toMatchObject({
      responseId: expect.any(String),
      sourceChannel: 'phone',
      revision: { id: REVISION_ID, version: 1, kind: 'manual_correction' },
    });
    expect(responseCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceKind: 'manual_entry',
        sourceAuthenticity: 'operator_attested',
        sourceChannel: 'phone',
        attestedByUserId: ACTOR_ID,
        createdByUserId: ACTOR_ID,
        parseStatus: 'pending',
      }),
    });
    expect(evidenceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        responseId: result.responseId,
        kind: 'manual_attestation',
        textSnapshot: 'Quoted 10 pcs at USD 12, lead time 7 days.',
        capturedByUserId: ACTOR_ID,
        captureStatus: 'ready',
      }),
    });
    expect(revisionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          responseId: result.responseId,
          kind: 'manual_correction',
          status: 'draft',
        }),
      }),
    );
    expect(ensureCaptureTask).toHaveBeenCalledWith(
      expect.objectContaining({
        durableSourceId: result.responseId,
        sourceType: 'phone',
        processKey: 'procurement_supplier_response',
      }),
      tx,
    );
    expect(taskUpdate).toHaveBeenCalled();
    expect(taskEventCreate).toHaveBeenCalled();
    expect(operationCreate).toHaveBeenCalled();
    expect(audit.recordEventDurably).toHaveBeenCalled();
  });
});
