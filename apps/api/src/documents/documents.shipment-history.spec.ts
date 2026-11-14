import type { AuthUser } from '../auth/auth.types';
import { DocumentsService } from './documents.service';

// Unit-only doubles for impossible origin/status pairs; PG covers valid native history.
describe('U4 F1 shipment document parent boundary', () => {
  const tenantId = 'u4-doc-shipment';
  const actor = {
    id: 'actor',
    tenantId,
    login: 'unit',
    displayName: 'Unit',
    roles: [],
    permissions: ['shipment.write'],
  } as AuthUser;
  type Parent = {
    id: string;
    tenantId: string;
    origin: string;
    status: string;
    sourcePurchaseOrderId?: string | null;
    linkedPurchaseOrderJson?: { id: string } | null;
  };
  const ordinary = {
    id: 'shipment',
    tenantId,
    origin: 'sourced',
    status: 'planned',
  };
  function harness(shipment: Parent | null, po: Parent | null = null) {
    const document = {
      id: 'doc',
      entityType: 'shipment',
      entityId: 'shipment',
      documentType: 'invoice',
      documentNo: 'DOC',
      title: 'Before',
      status: 'draft',
      fileCount: 1,
      updatedAt: '2026-10-01',
    };
    const lookup = (row: Parent | null) =>
      jest.fn(async ({ where }: { where: { id: string; tenantId: string } }) =>
        row?.id === where.id && row.tenantId === where.tenantId ? row : null,
      );
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const recordEvent = jest.fn().mockResolvedValue(undefined);
    const service = Object.assign(Object.create(DocumentsService.prototype), {
      documentsByTenant: new Map([[tenantId, Promise.resolve([document])]]),
      tenantContext: { getTenantId: () => tenantId },
      prismaService: {
        connectionEnabled: true,
        logShipment: { findFirst: lookup(shipment) },
        procPurchaseOrder: { findFirst: lookup(po) },
        docLinkedDocument: { updateMany },
      },
      auditService: { recordEvent },
    }) as DocumentsService;
    return { service, document, updateMany, recordEvent };
  }
  const cases: Array<[string, Parent | null, Parent | null, number]> = [
    [
      'F6 external document without either PO reference',
      {
        ...ordinary,
        origin: 'external_document',
        sourcePurchaseOrderId: null,
        linkedPurchaseOrderJson: null,
      },
      null,
      404,
    ],
    [
      'history origin with active status',
      { ...ordinary, origin: 'external_history' },
      null,
      409,
    ],
    [
      'history status with sourced origin',
      { ...ordinary, status: 'historical_executed' },
      null,
      409,
    ],
    ['missing shipment', null, null, 404],
    ['foreign shipment', { ...ordinary, tenantId: 'foreign' }, null, 404],
    [
      'legacy JSON historical PO',
      { ...ordinary, linkedPurchaseOrderJson: { id: 'po' } },
      { id: 'po', tenantId, origin: 'external_history', status: 'sent' },
      409,
    ],
    [
      'missing referenced PO',
      { ...ordinary, sourcePurchaseOrderId: 'po' },
      null,
      404,
    ],
    [
      'foreign JSON PO',
      { ...ordinary, linkedPurchaseOrderJson: { id: 'po' } },
      { id: 'po', tenantId: 'foreign', origin: 'sourced', status: 'sent' },
      404,
    ],
  ];
  it.each(cases)(
    'refuses %s before document/cache/audit effects',
    async (_label, shipment, po, status) => {
      const h = harness(shipment, po);
      const before = structuredClone(h.document);
      const result = await h.service
        .updateDocumentStatus(
          'doc',
          { status: 'issued', title: 'After', fileCount: 9 },
          actor,
        )
        .then(
          () => null,
          (error) => error,
        );
      expect({
        status: result?.getStatus?.(),
        document: h.document,
        cache: await h.service.listDocuments(),
        writes: h.updateMany.mock.calls,
        audits: h.recordEvent.mock.calls,
      }).toEqual({
        status,
        document: before,
        cache: [before],
        writes: [],
        audits: [],
      });
    },
  );
  it('allows ordinary active sourced shipment documents', async () => {
    const h = harness(ordinary);
    await expect(
      h.service.updateDocumentStatus('doc', { status: 'issued' }, actor),
    ).resolves.toMatchObject({ document: { status: 'issued' } });
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.recordEvent).toHaveBeenCalledTimes(1);
  });

  it('F6 allows an external shipment document with a visible actual PO parent', async () => {
    const h = harness(
      { ...ordinary, origin: 'external_document', sourcePurchaseOrderId: 'po' },
      { id: 'po', tenantId, origin: 'external_document', status: 'sent' },
    );
    await expect(
      h.service.updateDocumentStatus(
        'doc',
        { status: 'issued', title: 'After', fileCount: 9 },
        actor,
      ),
    ).resolves.toMatchObject({
      document: { status: 'issued', title: 'After', fileCount: 9 },
    });
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.recordEvent).toHaveBeenCalledTimes(1);
  });
});
