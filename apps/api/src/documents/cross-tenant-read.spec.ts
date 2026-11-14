/**
 * Cross-tenant READ isolation for DocumentsService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the single shared cache array + cachedTenantId with a per-tenant
 * Map<tenantId, Promise<Record[]>>, so a tenant's document lookups only ever see
 * its own records — fixing the cross-tenant read leak.
 *
 * DocumentsService has no create path, so this runs with a DB-enabled prisma
 * whose findMany is tenant-aware: each tenant loads only its own rows.
 */

import { NotFoundException } from '@nestjs/common';
import { DocumentsService } from './documents.service';
import type { AuthUser } from '../auth/auth.types';

let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
function switchTenant(id: string) {
  currentTenantId = id;
}

const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };

const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-a',
  login: 'admin',
  displayName: 'Admin',
  permissions: ['document.manage'],
} as unknown as AuthUser;

const DOC_A = {
  id: 'doc-a',
  entityType: 'rfq',
  entityId: 'rfq-1',
  documentType: 'incoming_request',
  documentNo: 'DOC-A-0001',
  title: 'Tenant A doc',
  status: 'received',
  fileCount: 1,
  updatedAtText: '2026-06-01T00:00:00Z',
};
const DOC_B = { ...DOC_A, id: 'doc-b', documentNo: 'DOC-B-0001', title: 'Tenant B doc' };

function makeDbPrisma() {
  return {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
    docLinkedDocument: {
      findMany: jest.fn().mockImplementation(({ where }: any) =>
        Promise.resolve(where.tenantId === 'tenant-a' ? [DOC_A] : [DOC_B]),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

describe('Cross-tenant READ isolation — DocumentsService (BUG-135/Phase B)', () => {
  let service: DocumentsService;
  let dbPrisma: ReturnType<typeof makeDbPrisma>;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    dbPrisma = makeDbPrisma();
    service = new DocumentsService(
      dbPrisma as any,
      mockAudit as any,
      mockTenantContext as any,
    );
  });

  it("tenant-B's document list does not include tenant-A's document", async () => {
    switchTenant('tenant-a');
    const aList = await service.listDocuments();
    expect(aList.some((d) => d.id === 'doc-a')).toBe(true);

    switchTenant('tenant-b');
    const bList = await service.listDocuments();
    expect(bList.some((d) => d.id === 'doc-a')).toBe(false);
    expect(bList.some((d) => d.id === 'doc-b')).toBe(true);
  });

  it('tenant-B cannot mutate a document belonging to tenant-A', async () => {
    switchTenant('tenant-a');
    await service.listDocuments(); // warm tenant-a bucket

    switchTenant('tenant-b');
    await expect(
      service.updateDocumentStatus('doc-a', { status: 'issued' } as any, actor),
    ).rejects.toThrow(NotFoundException);
  });

  it('concurrent cold getDocuments for one tenant share a single bucket', async () => {
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (service as any).getDocuments(),
      (service as any).getDocuments(),
    ]);
    expect(a).toBe(b);
    // one cold load for tenant-x (tenant-a default never warmed in this test)
    expect(dbPrisma.docLinkedDocument.findMany).toHaveBeenCalledTimes(1);
  });

  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([DOC_A]);
    const failPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      docLinkedDocument: { findMany },
    };
    const failService = new DocumentsService(
      failPrisma as any,
      mockAudit as any,
      mockTenantContext as any,
    );
    switchTenant('tenant-y');
    await expect((failService as any).getDocuments()).rejects.toThrow('db down');
    await expect((failService as any).getDocuments()).resolves.toHaveLength(1);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
