import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ClaimsService } from './claims.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { InventoryService } from '../inventory/inventory.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockTenantContext = { getTenantId: () => 'default' };

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockInventory = {
  createClaimMovement: jest.fn().mockResolvedValue({ id: 'movement-id', movementNo: 'MOV-1' }),
};
const mockHandoffs = {
  createHandoff: jest.fn().mockResolvedValue(null),
  cancelPendingForEntity: jest.fn().mockResolvedValue(0),
};

const actor: AuthUser = {
  id: 'user-1', tenantId: 'test-tenant', login: 'admin', displayName: 'Admin',
  roles: ['system_admin'], permissions: ['claim.write', 'inventory.write'],
};

function makeCreateInput(overrides: Record<string, unknown> = {}) {
  return {
    claimType: 'from_customer' as const,
    causeType: 'defect' as const,
    clientCompanyName: 'Acme Corp',
    responsibleUser: 'admin',
    items: [
      { productId: 'prod-1', productName: 'Drill X200', quantity: 2, uomCode: 'pcs' },
    ],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('ClaimsService', () => {
  let service: ClaimsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClaimsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: AlertsService, useValue: mockAlerts },
        { provide: InventoryService, useValue: mockInventory },
        { provide: TenantContextService, useValue: mockTenantContext },
        { provide: HandoffsService, useValue: mockHandoffs },
      ],
    }).compile();
    service = module.get<ClaimsService>(ClaimsService);
    await service.onModuleInit();
  });

  // ── createClaim ─────────────────────────────────────────────────────────────

  describe('createClaim', () => {
    it('serializes concurrent creates so committed claims receive distinct numbers', async () => {
      let release!: () => void;
      let entered!: () => void;
      const firstWriteEntered = new Promise<void>(resolve => { entered = resolve; });
      const firstWrite = new Promise<void>(resolve => { release = resolve; });
      const persist = jest.spyOn(service as unknown as { persistClaim: () => Promise<void> }, 'persistClaim')
        .mockImplementationOnce(async () => { entered(); await firstWrite; })
        .mockResolvedValue(undefined);
      const first = service.createClaim(makeCreateInput(), actor);
      await firstWriteEntered;
      const second = service.createClaim(makeCreateInput(), actor);
      await Promise.resolve();
      expect(persist).toHaveBeenCalledTimes(1);
      release();
      const [left, right] = await Promise.all([first, second]);
      expect(left.claim.claimNo).not.toBe(right.claim.claimNo);
      expect(persist).toHaveBeenCalledTimes(2);
    });
    it('does not publish a phantom claim when persistence fails', async () => {
      const before = await service.getClaimsWorkspace();
      jest.spyOn(service as unknown as { persistClaim: () => Promise<void> }, 'persistClaim')
        .mockRejectedValueOnce(new Error('database write failed'));
      await expect(service.createClaim(makeCreateInput(), actor)).rejects.toThrow('database write failed');
      const after = await service.getClaimsWorkspace();
      expect(after.items).toEqual(before.items);
      expect(mockAudit.recordEvent).not.toHaveBeenCalled();
      await service.createClaim(makeCreateInput(), actor);
      expect((await service.getClaimsWorkspace()).items).toHaveLength(before.items.length + 1);
    });

    it('rejects a missing company before attempting a persistent write', async () => {
      mockPrisma.connectionEnabled = true;
      try {
        await expect(service.createClaim(makeCreateInput(), actor)).rejects.toMatchObject({
          response: { code: 'CLAIM_COMPANY_REQUIRED' },
        });
      } finally {
        mockPrisma.connectionEnabled = false;
      }
    });
    it('creates with status=open and correct claimNo format', async () => {
      const ws = await service.createClaim(makeCreateInput(), actor);
      expect(ws.claim.status).toBe('open');
      expect(ws.claim.claimNo).toMatch(/^CLM-\d{4}-\d{4}$/);
    });

    it('generates UUID for claim id', async () => {
      const ws = await service.createClaim(makeCreateInput(), actor);
      expect(ws.claim.id).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('records audit event', async () => {
      await service.createClaim(makeCreateInput(), actor);
      expect(mockAudit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'claim.created' }),
      );
    });

    it('adds a timeline entry on creation', async () => {
      const ws = await service.createClaim(makeCreateInput(), actor);
      expect(ws.timeline.length).toBeGreaterThan(0);
    });
  });

  // ── state machine — allowed transitions ─────────────────────────────────────

  describe('state machine — allowed transitions', () => {
    it('open → under_review via reviewClaim', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      const ws = await service.reviewClaim(created.claim.id, { note: 'Checking' }, actor);
      expect(ws.claim.status).toBe('under_review');
    });

    it('under_review → accepted via resolveClaim', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      const ws = await service.resolveClaim(
        created.claim.id,
        { decision: 'accepted', resolutionType: 'replacement' },
        actor,
      );
      expect(ws.claim.status).toBe('accepted');
    });

    it('under_review → rejected via resolveClaim', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      const ws = await service.resolveClaim(
        created.claim.id,
        { decision: 'rejected', resolutionNote: 'Not our fault' },
        actor,
      );
      expect(ws.claim.status).toBe('rejected');
    });

    it('open → rejected directly', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      const ws = await service.resolveClaim(
        created.claim.id,
        { decision: 'rejected' },
        actor,
      );
      expect(ws.claim.status).toBe('rejected');
    });

    it('accepted → resolved via closeClaim', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      await service.resolveClaim(created.claim.id, { decision: 'accepted' }, actor);
      const ws = await service.closeClaim(created.claim.id, {}, actor);
      expect(ws.claim.status).toBe('resolved');
    });

    it('rejected → resolved via closeClaim', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.resolveClaim(created.claim.id, { decision: 'rejected' }, actor);
      const ws = await service.closeClaim(created.claim.id, {}, actor);
      expect(ws.claim.status).toBe('resolved');
    });
  });

  // ── state machine — forbidden transitions ───────────────────────────────────

  describe('state machine — forbidden transitions', () => {
    it('open cannot jump to resolved', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await expect(service.closeClaim(created.claim.id, {}, actor)).rejects.toThrow(BadRequestException);
    });

    it('resolved cannot transition further', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.resolveClaim(created.claim.id, { decision: 'rejected' }, actor);
      await service.closeClaim(created.claim.id, {}, actor);
      await expect(service.closeClaim(created.claim.id, {}, actor)).rejects.toThrow(BadRequestException);
    });

    it('accepted cannot go to under_review again', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      await service.resolveClaim(created.claim.id, { decision: 'accepted' }, actor);
      await expect(service.reviewClaim(created.claim.id, {}, actor)).rejects.toThrow(BadRequestException);
    });
  });

  // The three cases above each tried one move. Every status against every target, with the
  // claim left unchanged on refusal: open → under_review|rejected → accepted|rejected → resolved.
  describe('state machine — every status against every target', () => {
    const ALLOWED: Record<string, string[]> = {
      open: ['under_review', 'rejected'],
      under_review: ['accepted', 'rejected'],
      accepted: ['resolved'],
      rejected: ['resolved'],
      resolved: [],
    };
    type Step = (id: string) => Promise<unknown>;
    const to: Record<string, Step> = {
      under_review: (id) => service.reviewClaim(id, {}, actor),
      accepted: (id) => service.resolveClaim(id, { decision: 'accepted' }, actor),
      rejected: (id) => service.resolveClaim(id, { decision: 'rejected' }, actor),
      resolved: (id) => service.closeClaim(id, {}, actor),
    };
    const pathTo: Record<string, string[]> = {
      open: [], under_review: ['under_review'], accepted: ['under_review', 'accepted'],
      rejected: ['rejected'], resolved: ['rejected', 'resolved'],
    };
    const cases = Object.keys(ALLOWED).flatMap((from) => Object.keys(to).map((target) => [from, target] as const));

    it.each(cases)('%s → %s follows the table', async (from, target) => {
      const { claim } = await service.createClaim(makeCreateInput(), actor);
      for (const step of pathTo[from]!) await to[step]!(claim.id);
      expect((await service.getClaimWorkspace(claim.id)).claim.status).toBe(from);
      if (ALLOWED[from]!.includes(target)) {
        await to[target]!(claim.id);
        expect((await service.getClaimWorkspace(claim.id)).claim.status).toBe(target);
      } else {
        const before = await service.getClaimWorkspace(claim.id);
        await expect(to[target]!(claim.id)).rejects.toThrow(BadRequestException);
        const after = await service.getClaimWorkspace(claim.id);
        expect(after.claim.status).toBe(from);
        expect(after.timeline).toEqual(before.timeline);
      }
    });
  });

  describe('serialized transition fences', () => {
    it.each(['accepted', 'rejected'] as const)(
      'clears overdue in the immediate detail and list after %s and resolved transitions',
      async (decision) => {
        const created = await service.createClaim(makeCreateInput(), actor);
        created.claim.createdAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
        created.claim.isOverdue = true;
        const listItem = async () => (await service.getClaimsWorkspace()).items.find(
          (item) => item.id === created.claim.id,
        );
        expect((await listItem())?.isOverdue).toBe(true);

        const reviewed = await service.reviewClaim(created.claim.id, {}, actor);
        expect(reviewed.claim.isOverdue).toBe(true);
        const decided = await service.resolveClaim(created.claim.id, { decision }, actor);
        expect(decided.claim.isOverdue).toBe(false);
        expect((await service.getClaimWorkspace(created.claim.id)).claim.isOverdue).toBe(false);
        expect((await listItem())?.isOverdue).toBe(false);

        const resolved = await service.closeClaim(created.claim.id, {}, actor);
        expect(resolved.claim.isOverdue).toBe(false);
        expect((await service.getClaimWorkspace(created.claim.id)).claim.isOverdue).toBe(false);
        expect((await listItem())?.isOverdue).toBe(false);
      },
    );

    it('keeps the cached state unchanged when audit fails', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      mockAudit.recordEvent.mockRejectedValueOnce(new Error('audit unavailable'));
      await expect(service.reviewClaim(created.claim.id, { note: 'Check' }, actor))
        .rejects.toThrow('audit unavailable');
      const after = await service.getClaimWorkspace(created.claim.id);
      expect(after.claim.status).toBe('open');
      expect(after.timeline).toEqual(created.timeline);
    });

    it('rejects a stale expected version without changing status', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      await expect(service.resolveClaim(created.claim.id, {
        decision: 'rejected', expectedUpdatedAt: created.claim.updatedAt,
      }, actor)).rejects.toThrow(ConflictException);
      expect((await service.getClaimWorkspace(created.claim.id)).claim.status).toBe('under_review');
    });

    it('makes a versionless inventory acceptance lose after a concurrent rejection', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      let entered!: () => void;
      let release!: () => void;
      const atAudit = new Promise<void>((resolve) => { entered = resolve; });
      const heldAudit = new Promise<void>((resolve) => { release = resolve; });
      mockAudit.recordEvent.mockImplementationOnce(async () => { entered(); await heldAudit; });
      const reject = service.resolveClaim(created.claim.id, { decision: 'rejected' }, actor);
      await atAudit;
      const accept = service.resolveClaim(created.claim.id, {
        decision: 'accepted', postInventoryReturn: true,
      }, actor);
      release();
      await reject;
      await expect(accept).rejects.toThrow(BadRequestException);
      expect(mockInventory.createClaimMovement).not.toHaveBeenCalled();
      expect((await service.getClaimWorkspace(created.claim.id)).claim.status).toBe('rejected');
    });
  });

  // ── inventory movements ─────────────────────────────────────────────────────

  describe('inventory movements on resolveClaim', () => {
    it('requires warehouse authority only for a requested physical acceptance', async () => {
      const { claim } = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(claim.id, {}, actor);
      const claimsOnly: AuthUser = { ...actor, permissions: ['claim.write'] };
      await expect(service.resolveClaim(claim.id, { decision: 'accepted', postInventoryReturn: true }, claimsOnly))
        .rejects.toMatchObject({ response: { missingPermissions: ['inventory.write'] } });
      const accepted = await service.resolveClaim(claim.id, { decision: 'accepted' }, claimsOnly);
      expect(accepted.timeline[0].inventoryReturn).toEqual({ requested: false, posted: false, lines: [] });
      expect(mockInventory.createClaimMovement).not.toHaveBeenCalled();
    });

    it('posts return_from_customer movement when accepted + postInventoryReturn', async () => {
      const created = await service.createClaim(makeCreateInput({ claimType: 'from_customer' }), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      await service.resolveClaim(
        created.claim.id,
        { decision: 'accepted', postInventoryReturn: true },
        actor,
      );
      expect(mockInventory.createClaimMovement).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'return_from_customer' }),
      );
    });

    it('posts return_to_supplier movement for to_supplier claim type', async () => {
      const created = await service.createClaim(makeCreateInput({ claimType: 'to_supplier' }), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      await service.resolveClaim(
        created.claim.id,
        { decision: 'accepted', postInventoryReturn: true },
        actor,
      );
      expect(mockInventory.createClaimMovement).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: 'return_to_supplier' }),
      );
    });

    it('does not post inventory when postInventoryReturn=false', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      await service.resolveClaim(
        created.claim.id,
        { decision: 'accepted', postInventoryReturn: false },
        actor,
      );
      expect(mockInventory.createClaimMovement).not.toHaveBeenCalled();
    });

    it('does not post inventory when claim is rejected', async () => {
      const created = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(created.claim.id, {}, actor);
      const rejected = await service.resolveClaim(
        created.claim.id,
        { decision: 'rejected', postInventoryReturn: true },
        actor,
      );
      expect(rejected.timeline[0].inventoryReturn).toMatchObject({
        requested: true, posted: false, lines: [{ outcome: 'not_posted', reason: 'not_accepted', movementId: null }],
      });
      expect(mockInventory.createClaimMovement).not.toHaveBeenCalled();
    });
  });

  // ── getClaimsWorkspace ──────────────────────────────────────────────────────

  describe('getClaimsWorkspace', () => {
    it('summary counts open and under_review separately', async () => {
      await service.createClaim(makeCreateInput(), actor);
      const c2 = await service.createClaim(makeCreateInput(), actor);
      await service.reviewClaim(c2.claim.id, {}, actor);

      const ws = await service.getClaimsWorkspace();
      expect(ws.summary.open).toBeGreaterThanOrEqual(1);
      expect(ws.summary.underReview).toBeGreaterThanOrEqual(1);
    });
  });

  // ── not found ───────────────────────────────────────────────────────────────

  describe('not found', () => {
    it('reviewClaim throws NotFoundException for unknown id', async () => {
      await expect(service.reviewClaim('nope', {}, actor)).rejects.toThrow(NotFoundException);
    });

    it('resolveClaim throws NotFoundException for unknown id', async () => {
      await expect(
        service.resolveClaim('nope', { decision: 'accepted' }, actor),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
