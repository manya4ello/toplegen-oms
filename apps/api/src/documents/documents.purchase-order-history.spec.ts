import type { AuthUser } from '../auth/auth.types';
import type { LinkedDocumentSummary } from './documents.types';
import { DocumentsService } from './documents.service';

// Deliberately separate from the accepted U9 SO suite. This is unit evidence;
// purchase-order-sourcing-origin.pg.spec.ts supplies the real PG checkpoint.
describe('FEAT136 U4 existing purchase-order document origin boundary', () => {
  const tenantId = 'u4-document-tenant';
  const parentId = '11111111-1111-4111-8111-111111111111';
  const actor: AuthUser = {
    id: '22222222-2222-4222-8222-222222222222',
    tenantId,
    login: 'u4-author',
    displayName: 'U4 author',
    roles: [],
    permissions: ['purchase_order.write'],
  };
  type Parent = {
    id: string;
    tenantId: string;
    origin: string;
    status: string;
  };
  function harness(parent: Parent | null) {
    const document: LinkedDocumentSummary = {
      id: 'u4-linked-document',
      entityType: 'purchase_order',
      entityId: parentId,
      documentType: 'invoice',
      documentNo: 'U4-LEGACY',
      title: 'Original',
      status: 'draft',
      fileCount: 1,
      updatedAt: '2026-10-01',
    };
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const recordEvent = jest.fn().mockResolvedValue(undefined);
    const findFirst = jest.fn(
      async ({ where }: { where: { id?: string; tenantId?: string } }) =>
        parent && parent.id === where.id && parent.tenantId === where.tenantId
          ? parent
          : null,
    );
    const documentsByTenant = new Map([
      [tenantId, Promise.resolve([document])],
    ]);
    const service = Object.assign(Object.create(DocumentsService.prototype), {
      documentsByTenant,
      tenantContext: { getTenantId: () => tenantId },
      prismaService: {
        connectionEnabled: true,
        procPurchaseOrder: { findFirst },
        docLinkedDocument: { updateMany },
      },
      auditService: { recordEvent },
    }) as DocumentsService;
    return { service, document, updateMany, recordEvent };
  }

  it.each(['closed', 'sent', 'confirmed_by_supplier'])(
    'rejects external_history with display status %s before existing child effects',
    async (status) => {
      const h = harness({
        id: parentId,
        tenantId,
        origin: 'external_history',
        status,
      });
      const before = structuredClone(h.document);
      const result = await h.service
        .updateDocumentStatus(
          h.document.id,
          { status: 'issued', title: 'Altered title', fileCount: 9 },
          actor,
        )
        .then(
          (value) => ({ value, error: null }),
          (error) => ({ value: null, error }),
        );
      expect({
        status: result.error?.getStatus?.(),
        document: h.document,
        writes: h.updateMany.mock.calls,
        audits: h.recordEvent.mock.calls,
        cache: await h.service.listDocuments(),
      }).toEqual({
        status: 409,
        document: before,
        writes: [],
        audits: [],
        cache: [before],
      });
    },
  );

  it('refuses a foreign PO parent before modifying its locally linked document', async () => {
    const h = harness({
      id: parentId,
      tenantId: 'foreign',
      origin: 'sourced',
      status: 'sent',
    });
    const before = structuredClone(h.document);
    await expect(
      h.service.updateDocumentStatus(
        h.document.id,
        { status: 'issued' },
        actor,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(h.document).toEqual(before);
    expect(h.updateMany).not.toHaveBeenCalled();
    expect(h.recordEvent).not.toHaveBeenCalled();
  });

  it('preserves ordinary sourced PO document updates', async () => {
    const h = harness({
      id: parentId,
      tenantId,
      origin: 'sourced',
      status: 'sent',
    });
    const result = await h.service.updateDocumentStatus(
      h.document.id,
      { status: 'issued', title: '  Updated  ', fileCount: 2 },
      actor,
    );
    expect(result.document).toMatchObject({
      status: 'issued',
      title: 'Updated',
      fileCount: 2,
    });
    expect(h.updateMany).toHaveBeenCalledTimes(1);
    expect(h.recordEvent).toHaveBeenCalledTimes(1);
    expect(await h.service.listDocuments()).toEqual([result.document]);
  });
});
