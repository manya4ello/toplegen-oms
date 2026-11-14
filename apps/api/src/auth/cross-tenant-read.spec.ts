/**
 * Cross-tenant READ isolation (BUG-135 Phase B regression gate).
 *
 * Phase B replaces the single shared cache array with a per-tenant
 * Map<tenantId, Record[]>, so a tenant's record lookups (getRecord) only ever
 * see its own records — fixing the cross-tenant read leak. ClaimsService is the
 * reference (a leaf service with no cross-service sync coupling); the other
 * Phase-B services follow the same Map pattern.
 *
 * Runs in no-DB mode: getClaims() returns a fresh per-tenant bucket, so a claim
 * created under tenant-A is absent from tenant-B's bucket.
 */

import { NotFoundException } from '@nestjs/common';
import { ClaimsService } from '../claims/claims.service';
import type { AuthUser } from '../auth/auth.types';

let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
function switchTenant(id: string) {
  currentTenantId = id;
}

const mockPrisma = { connectionEnabled: false, connectIfConfigured: jest.fn().mockResolvedValue(false) };
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined), resolveByEntity: jest.fn().mockResolvedValue(undefined) };
const mockInventory = { createClaimMovement: jest.fn().mockResolvedValue(undefined) };
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null), cancelPendingForEntity: jest.fn().mockResolvedValue(0) };

const actor: AuthUser = {
  id: 'user-1', tenantId: 'tenant-a', login: 'admin', displayName: 'Admin',
  permissions: ['claim.write'],
} as unknown as AuthUser;

function makeCreateInput() {
  return {
    claimType: 'from_customer' as const,
    causeType: 'defect' as const,
    clientCompanyName: 'Acme Corp',
    responsibleUser: 'admin',
    items: [{ productId: 'prod-1', productName: 'Drill X200', quantity: 2, uomCode: 'pcs' }],
  };
}

describe('Cross-tenant READ isolation (BUG-135/Phase B)', () => {
  let service: ClaimsService;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    service = new ClaimsService(
      mockPrisma as any,
      mockAudit as any,
      mockAlerts as any,
      mockInventory as any,
      mockTenantContext as any,
      mockHandoffs as any,
    );
  });

  async function seedClaimForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const ws = await service.createClaim(makeCreateInput() as any, actor);
    return ws.claim.id;
  }

  it('tenant-B cannot read a claim created by tenant-A; tenant-A can', async () => {
    const id = await seedClaimForTenantA();

    switchTenant('tenant-b');
    await expect(service.getClaimWorkspace(id)).rejects.toThrow(NotFoundException);

    switchTenant('tenant-a');
    const found = await service.getClaimWorkspace(id);
    expect(found.claim.id).toBe(id);
  });

  it("tenant-B's claim list does not include tenant-A's claim", async () => {
    const id = await seedClaimForTenantA();

    switchTenant('tenant-b');
    const list = await service.listClaims();
    expect(list.some((c) => c.id === id)).toBe(false);
  });

  it('tenant-B cannot review (mutate) a claim created by tenant-A', async () => {
    const id = await seedClaimForTenantA();

    switchTenant('tenant-b');
    await expect(
      service.reviewClaim(id, { note: 'snooping' } as any, actor),
    ).rejects.toThrow(NotFoundException);
  });

  // Regression gate for the cold-load race: two concurrent first-access loads
  // for the same tenant must share ONE bucket, or a later load would overwrite a
  // bucket a just-created claim was unshifted into (Codex follow-up). Needs a
  // DB-enabled prisma (async loadFromPrisma) to open the race window.
  it('concurrent cold getClaims for one tenant share a single bucket', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      claim: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = new ClaimsService(
      dbPrisma as any, mockAudit as any, mockAlerts as any,
      mockInventory as any, mockTenantContext as any, mockHandoffs as any,
    );
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (dbService as any).getClaims(),
      (dbService as any).getClaims(),
    ]);
    expect(a).toBe(b); // same array instance → no overwrite, no lost write
    expect(dbPrisma.claim.findMany).toHaveBeenCalledTimes(1); // deduped load
  });

  // A failed load must NOT stay cached as a rejected promise (Codex follow-up):
  // the next call retries instead of failing forever.
  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      claim: { findMany },
    };
    const dbService = new ClaimsService(
      dbPrisma as any, mockAudit as any, mockAlerts as any,
      mockInventory as any, mockTenantContext as any, mockHandoffs as any,
    );
    switchTenant('tenant-y');
    await expect((dbService as any).getClaims()).rejects.toThrow('db down');
    await expect((dbService as any).getClaims()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
