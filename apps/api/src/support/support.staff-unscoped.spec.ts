import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { SupportService } from './support.service';

/**
 * BUG-131/U2: staff support paths are deliberately cross-tenant. Under the
 * global tenant guard they must run unscoped (staff list) or resolve the
 * ticket by id without a tenant filter (detail/reply/update); tenant-user
 * paths must stay tenant-scoped. These specs pin both behaviours by
 * observing (a) what `where` reaches Prisma and (b) whether the call ran
 * inside runUnscoped (getScopedTenantId() === null).
 */

const TICKET = {
  id: 'tkt-1',
  tenantId: 'tenant-b',
  status: 'new',
  messages: [],
};

interface Capture {
  where?: Record<string, unknown>;
  scopedTenantId: string | null | 'not-called';
}

function makeHarness() {
  const ctx = new TenantContextService();
  const captures: Record<string, Capture> = {
    findMany: { scopedTenantId: 'not-called' },
    findFirst: { scopedTenantId: 'not-called' },
    updateMany: { scopedTenantId: 'not-called' },
  };
  const record =
    (op: string, result: unknown) =>
    (args: { where?: Record<string, unknown> }) => {
      captures[op] = {
        where: args?.where,
        scopedTenantId: ctx.getScopedTenantId(),
      };
      return Promise.resolve(result);
    };
  const prisma = {
    supportTicket: {
      findMany: jest.fn(record('findMany', [])),
      findFirst: jest.fn(record('findFirst', { ...TICKET })),
      updateMany: jest.fn(record('updateMany', { count: 1 })),
    },
    supportTicketRead: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
    },
    supportTicketMessage: {
      create: jest.fn().mockResolvedValue({ id: 'msg-1' }),
      count: jest.fn().mockResolvedValue(0),
    },
  } as unknown as PrismaService;
  const service = new SupportService(prisma, ctx);
  return { ctx, prisma, captures, service };
}

describe('SupportService staff cross-tenant paths (BUG-131/U2)', () => {
  it('staff listTickets without tenantId runs unscoped and unfiltered', async () => {
    const { ctx, captures, service } = makeHarness();

    await ctx.run('tenant-a', () =>
      service.listTickets({}, 'staff-1', 'staff'),
    );

    expect(captures.findMany.where).toEqual({});
    expect(captures.findMany.scopedTenantId).toBeNull();
  });

  it('staff listTickets with an explicit tenant filter keeps the filter', async () => {
    const { ctx, captures, service } = makeHarness();

    await ctx.run('tenant-a', () =>
      service.listTickets({ tenantId: 'tenant-b' }, 'staff-1', 'staff'),
    );

    expect(captures.findMany.where).toEqual({ tenantId: 'tenant-b' });
  });

  it('tenant listTickets stays scoped to the given tenant', async () => {
    const { ctx, captures, service } = makeHarness();

    await ctx.run('tenant-a', () =>
      service.listTickets({ tenantId: 'tenant-a', createdById: 'u1' }, 'u1', 'tenant'),
    );

    expect(captures.findMany.where).toEqual({
      tenantId: 'tenant-a',
      createdById: 'u1',
    });
    expect(captures.findMany.scopedTenantId).toBe('tenant-a');
  });

  it('staff getTicket resolves cross-tenant by id only', async () => {
    const { ctx, captures, service } = makeHarness();

    const result = await ctx.run('tenant-a', () =>
      service.getTicket('tkt-1', 'staff'),
    );

    expect(captures.findFirst.where).toEqual({ id: 'tkt-1' });
    expect(captures.findFirst.scopedTenantId).toBeNull();
    expect(result.ticket.id).toBe('tkt-1');
  });

  it('tenant getTicket keeps the tenant filter', async () => {
    const { ctx, captures, service } = makeHarness();
    const prismaFindFirst = jest.fn().mockResolvedValue({ ...TICKET, tenantId: 'tenant-a' });
    (service as unknown as { prisma: { supportTicket: { findFirst: jest.Mock } } })
      .prisma.supportTicket.findFirst = prismaFindFirst;

    await ctx.run('tenant-a', () => service.getTicket('tkt-1', 'tenant', 'tenant-a'));

    expect(prismaFindFirst.mock.calls[0][0].where).toEqual({
      id: 'tkt-1',
      tenantId: 'tenant-a',
    });
    void captures;
  });

  it("staff addMessage targets the ticket's own tenant in follow-up writes", async () => {
    const { ctx, captures, service } = makeHarness();

    await ctx.run('tenant-a', () =>
      service.addMessage('tkt-1', { id: 's1', name: 'Staff', role: 'staff' }, 'hi'),
    );

    expect(captures.findFirst.where).toEqual({ id: 'tkt-1' });
    expect(captures.findFirst.scopedTenantId).toBeNull();
    // status auto-transition new -> in_progress writes with the ticket's tenant
    expect(captures.updateMany.where).toEqual({
      id: 'tkt-1',
      tenantId: 'tenant-b',
    });
  });

  it('staff updateTicket resolves cross-tenant and writes with the ticket tenant', async () => {
    const { ctx, captures, service } = makeHarness();

    await ctx.run('tenant-a', () =>
      service.updateTicket('tkt-1', { status: 'in_progress' }),
    );

    expect(captures.findFirst.where).toEqual({ id: 'tkt-1' });
    expect(captures.findFirst.scopedTenantId).toBeNull();
    expect(captures.updateMany.where).toEqual({
      id: 'tkt-1',
      tenantId: 'tenant-b',
    });
  });
});
