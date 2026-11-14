import { DocumentsService } from './documents.service';
import type { LinkedDocumentSummary, UpdateDocumentStatusRequest } from './documents.types';
import type { AuthUser } from '../auth/auth.types';

const tenantId = 'documents-history-tenant';
const parentId = '11111111-1111-4111-8111-111111111111';
const actor = {
  id: '22222222-2222-4222-8222-222222222222', tenantId,
  login: 'author', displayName: 'Author', roles: ['sales_manager'],
  permissions: ['sales_order.manage', 'shipment.write'],
} as AuthUser;
const markers = [
  { origin: 'external_history', status: 'historical_executed' },
  { origin: 'external_history', status: 'draft' },
  { origin: 'direct', status: 'historical_executed' },
];
type Parent = { id: string; tenantId: string; origin: string; status: string };
function harness(parent: Parent | null, entityType = 'sales_order') {
  const document: LinkedDocumentSummary = {
    id: 'linked-document', entityType, entityId: parentId,
    documentType: 'invoice', documentNo: 'DOC-legacy', title: 'Original title',
    status: 'draft', fileCount: 1, updatedAt: '2026-10-01',
  };
  const bucket = Promise.resolve([document]);
  const cache = new Map([[tenantId, bucket]]);
  const write = jest.fn().mockResolvedValue({ count: 1 });
  const findParent = jest.fn(async ({ where }: { where: { id?: string; tenantId?: string } }) =>
    parent && parent.id === where.id && parent.tenantId === where.tenantId ? parent : null);
  const audit = jest.fn().mockResolvedValue(undefined);
  const service = Object.assign(Object.create(DocumentsService.prototype), {
    documentsByTenant: cache,
    tenantContext: { getTenantId: () => tenantId },
    prismaService: { connectionEnabled: true, salesOrder: { findFirst: findParent },
      logShipment: { findFirst: jest.fn(async ({ where }: { where: { id?: string; tenantId?: string } }) =>
        where.id === parentId && where.tenantId === tenantId
          ? { id: parentId, tenantId, origin: 'sourced', status: 'planned', sourcePurchaseOrderId: null, linkedPurchaseOrderJson: null }
          : null) },
      docLinkedDocument: { updateMany: write } },
    auditService: { recordEvent: audit },
  }) as DocumentsService;
  return { service, document, bucket, cache, write, findParent, audit };
}
const mutations: Array<[string, UpdateDocumentStatusRequest]> = [
  ['status', { status: 'issued' }],
  ['title', { status: 'draft', title: 'Changed title' }],
  ['fileCount', { status: 'draft', fileCount: 2 }],
];

describe('DocumentsService linked sales-order historical boundary', () => {
  describe.each(markers)('$origin / $status', marker => {
    it.each(mutations)('refuses %s before database, cache or audit effects', async (_name, input) => {
      const h = harness({ id: parentId, tenantId, ...marker });
      const before = structuredClone(h.document);
      await expect(h.service.updateDocumentStatus(h.document.id, input, actor)).rejects.toMatchObject({ status: 409 });
      expect(h.findParent).toHaveBeenCalledWith(expect.objectContaining({ where: { id: parentId, tenantId } }));
      expect(h.write).not.toHaveBeenCalled();
      expect(h.audit).not.toHaveBeenCalled();
      expect(h.document).toEqual(before);
      expect(h.cache.get(tenantId)).toBe(h.bucket);
      expect(await h.bucket).toEqual([before]);
    });
  });
  it.each([
    ['missing', null],
    ['foreign', { id: parentId, tenantId: 'foreign-tenant', origin: 'direct', status: 'confirmed' }],
  ] as Array<[string, Parent | null]>)('refuses a %s parent without mutating a local linked document', async (_name, parent) => {
    const h = harness(parent);
    const before = structuredClone(h.document);
    await expect(h.service.updateDocumentStatus(h.document.id, { status: 'issued', title: 'Changed', fileCount: 9 }, actor)).rejects.toMatchObject({ status: 404 });
    expect(h.findParent).toHaveBeenCalledWith(expect.objectContaining({ where: { id: parentId, tenantId } }));
    expect(h.write).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.document).toEqual(before);
    expect(h.cache.get(tenantId)).toBe(h.bucket);
    expect(await h.bucket).toEqual([before]);
  });
  it.each(['sales_order', 'shipment'])('preserves ordinary %s document updates', async entityType => {
    const h = harness({ id: parentId, tenantId, origin: 'direct', status: 'confirmed' }, entityType);
    const result = await h.service.updateDocumentStatus(h.document.id, { status: 'issued', title: '  Updated  ', fileCount: 3 }, actor);
    expect(result.document).toMatchObject({ status: 'issued', title: 'Updated', fileCount: 3 });
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.write).toHaveBeenCalledWith({ where: { id: h.document.id, tenantId }, data: {
      status: 'issued', title: 'Updated', fileCount: 3, updatedAtText: result.document.updatedAt,
    } });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'document.status_updated', entityId: h.document.id }));
    expect(h.document).toEqual(result.document);
    if (entityType === 'shipment') expect(h.findParent).not.toHaveBeenCalled();
  });
});
