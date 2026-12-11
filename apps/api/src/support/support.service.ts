import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

const VALID_STATUSES = ['new', 'in_progress', 'waiting_for_customer', 'resolved', 'closed', 'reopened'];

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  new: ['in_progress'],
  in_progress: ['waiting_for_customer', 'resolved', 'closed'],
  waiting_for_customer: ['in_progress'],
  resolved: ['closed', 'reopened'],
  closed: ['reopened'],
  reopened: ['in_progress'],
};
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const VALID_CATEGORIES = ['onboarding', 'technical', 'billing', 'order', 'product', 'other'];

interface Actor {
  id: string;
  name: string;
  role: 'tenant' | 'staff';
}

@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async createTicket(
    tenantId: string,
    actor: Actor,
    input: {
      subject: string;
      description?: string;
      priority?: string;
      category?: string;
      linkedEntityType?: string;
      linkedEntityId?: string;
      linkedEntityLabel?: string;
    },
  ) {
    const count = await this.prisma.supportTicket.count({ where: { tenantId } });
    const ticketNo = `TKT-${String(count + 1).padStart(5, '0')}`;

    const ticket = await this.prisma.supportTicket.create({
      data: {
        id: randomUUID(),
        tenantId,
        ticketNo,
        subject: input.subject.trim(),
        description: input.description?.trim() || null,
        priority: VALID_PRIORITIES.includes(input.priority ?? '') ? input.priority! : 'normal',
        category: VALID_CATEGORIES.includes(input.category ?? '') ? input.category! : 'other',
        createdById: actor.id,
        createdByName: actor.name,
        createdByRole: actor.role,
        linkedEntityType: input.linkedEntityType || null,
        linkedEntityId: input.linkedEntityId || null,
        linkedEntityLabel: input.linkedEntityLabel || null,
      },
    });

    // Auto-create first message from description
    if (input.description?.trim()) {
      await this.prisma.supportTicketMessage.create({
        data: {
          id: randomUUID(),
          ticketId: ticket.id,
          authorId: actor.id,
          authorName: actor.name,
          authorRole: actor.role,
          body: input.description.trim(),
          isInternal: false,
        },
      });
    }

    // Mark as read for creator
    await this.markRead(ticket.id, actor.id);

    return ticket;
  }

  async listTickets(
    filters: {
      tenantId?: string;
      status?: string;
      assignedToId?: string;
      createdById?: string;
      q?: string;
      priority?: string;
      category?: string;
    },
    viewerId?: string,
    viewerRole?: 'tenant' | 'staff',
  ) {
    const where: Record<string, unknown> = {};
    // Tenant users always get tenantId from controller; internal staff may omit it to see all
    if (filters.tenantId) where['tenantId'] = filters.tenantId;
    if (filters.status) where['status'] = filters.status;
    if (filters.assignedToId === 'null') where['assignedToId'] = null;
    else if (filters.assignedToId) where['assignedToId'] = filters.assignedToId;
    if (filters.createdById) where['createdById'] = filters.createdById;
    if (filters.q?.trim()) {
      const match = { contains: filters.q.trim(), mode: 'insensitive' };
      where['OR'] = [{ ticketNo: match }, { subject: match }];
    }
    if (filters.priority) where['priority'] = filters.priority;
    if (filters.category) where['category'] = filters.category;

    const query = {
      where,
      orderBy: [
        { status: 'asc' as const }, // new first
        { updatedAt: 'desc' as const },
      ],
      select: {
        id: true,
        tenantId: true,
        ticketNo: true,
        subject: true,
        priority: true,
        status: true,
        category: true,
        createdByName: true,
        createdByRole: true,
        assignedToName: true,
        linkedEntityLabel: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { messages: true } },
      },
    };
    // BUG-131/U2: the staff inbox is deliberately PLATFORM-WIDE when no tenantId
    // filter is given — run it unscoped so the global tenant guard never
    // collapses it to the request-context tenant. No-op while the guard is off.
    const items =
      viewerRole === 'staff'
        ? await this.tenantContext.runUnscoped(() =>
            this.prisma.supportTicket.findMany(query),
          )
        : await this.prisma.supportTicket.findMany(query);

    // Compute unread counts if viewerId is known
    let readMap: Map<string, Date> | undefined;
    if (viewerId && items.length > 0) {
      const reads = await this.prisma.supportTicketRead.findMany({
        where: { userId: viewerId, ticketId: { in: items.map((t) => t.id) } },
      });
      readMap = new Map(reads.map((r) => [r.ticketId, r.lastReadAt]));
    }

    const enriched = await Promise.all(items.map(async (t) => {
      let hasUnread = false;
      let unreadCount = 0;

      if (viewerId && readMap) {
        const lastRead = readMap.get(t.id);
        // Count messages created after lastReadAt that are visible to this viewer
        const msgWhere: Record<string, unknown> = {
          ticketId: t.id,
          ...(lastRead ? { createdAt: { gt: lastRead } } : {}),
        };
        // Tenant viewers can't see internal messages
        if (viewerRole === 'tenant') {
          msgWhere['isInternal'] = false;
        }
        // Don't count own messages as unread
        msgWhere['authorId'] = { not: viewerId };

        unreadCount = await this.prisma.supportTicketMessage.count({ where: msgWhere });
        hasUnread = unreadCount > 0;
      }

      return {
        ...t,
        messageCount: t._count.messages,
        hasUnread,
        unreadCount,
      };
    }));

    return { items: enriched };
  }

  async getTicket(ticketId: string, viewerRole: 'tenant' | 'staff', tenantId?: string) {
    const include = {
      messages: {
        orderBy: { createdAt: 'asc' as const },
      },
    };
    // Staff without an explicit tenantId resolve the ticket CROSS-TENANT: the
    // tenant context of an internal request (if any) is unrelated to the
    // ticket's tenant, so falling back to getTenantId() would 404 on other
    // tenants' tickets (BUG-131/U2 audit).
    const ticket =
      viewerRole === 'staff' && !tenantId
        ? await this.tenantContext.runUnscoped(() =>
            this.prisma.supportTicket.findFirst({ where: { id: ticketId }, include }),
          )
        : await this.prisma.supportTicket.findFirst({
            where: {
              id: ticketId,
              tenantId: tenantId ?? this.tenantContext.getTenantId(),
            },
            include,
          });
    if (!ticket) throw new NotFoundException('Ticket not found');

    // Tenant users don't see internal messages
    const messages = viewerRole === 'tenant'
      ? ticket.messages.filter((m) => !m.isInternal)
      : ticket.messages;

    return { ticket: { ...ticket, messages } };
  }

  async addMessage(
    ticketId: string,
    actor: Actor,
    body: string,
    isInternal = false,
    tenantId?: string,
  ) {
    // Staff reply cross-tenant (see getTicket); tenant users stay scoped.
    const ticket =
      actor.role === 'staff' && !tenantId
        ? await this.tenantContext.runUnscoped(() =>
            this.prisma.supportTicket.findFirst({ where: { id: ticketId } }),
          )
        : await this.prisma.supportTicket.findFirst({
            where: {
              id: ticketId,
              tenantId: tenantId ?? this.tenantContext.getTenantId(),
            },
          });
    if (!ticket) throw new NotFoundException('Ticket not found');
    // Follow-up writes target the ticket's OWN tenant, not the request context.
    const tid = ticket.tenantId;

    const message = await this.prisma.supportTicketMessage.create({
      data: {
        id: randomUUID(),
        ticketId,
        authorId: actor.id,
        authorName: actor.name,
        authorRole: actor.role,
        body: body.trim(),
        isInternal,
      },
    });

    // Auto-update ticket status
    if (actor.role === 'staff' && ticket.status === 'new') {
      await this.prisma.supportTicket.updateMany({
        where: { id: ticketId, tenantId: tid },
        data: { status: 'in_progress' },
      });
    }
    // Tenant replied → move back to in_progress if waiting
    if (actor.role === 'tenant' && ticket.status === 'waiting_for_customer') {
      await this.prisma.supportTicket.updateMany({
        where: { id: ticketId, tenantId: tid },
        data: { status: 'in_progress' },
      });
    }

    // Touch updatedAt so ticket bubbles up in list
    await this.prisma.supportTicket.updateMany({
      where: { id: ticketId, tenantId: tid },
      data: { updatedAt: new Date() },
    });

    // Mark as read for the author (they just wrote it)
    await this.markRead(ticketId, actor.id);

    return message;
  }

  async updateTicket(
    ticketId: string,
    updates: {
      status?: string;
      priority?: string;
      assignedToId?: string;
      assignedToName?: string;
    },
    tenantId?: string,
  ) {
    // Only the internal (staff) controller calls this without tenantId —
    // resolve the ticket cross-tenant in that case (see getTicket).
    const ticket = tenantId
      ? await this.prisma.supportTicket.findFirst({
          where: { id: ticketId, tenantId },
        })
      : await this.tenantContext.runUnscoped(() =>
          this.prisma.supportTicket.findFirst({ where: { id: ticketId } }),
        );
    if (!ticket) throw new NotFoundException('Ticket not found');
    const tid = ticket.tenantId;

    const data: Record<string, unknown> = {};
    if (updates.status !== undefined) {
      if (!VALID_STATUSES.includes(updates.status)) throw new BadRequestException('Invalid status');
      const allowed = ALLOWED_TRANSITIONS[ticket.status] ?? [];
      if (!allowed.includes(updates.status)) {
        throw new BadRequestException(
          `Cannot transition from '${ticket.status}' to '${updates.status}'. Allowed: ${allowed.join(', ') || 'none'}`,
        );
      }
      data.status = updates.status;
      if (updates.status === 'resolved') data.resolvedAt = new Date();
      if (updates.status === 'closed') data.closedAt = new Date();
    }
    if (updates.priority !== undefined) {
      if (!VALID_PRIORITIES.includes(updates.priority)) throw new BadRequestException('Invalid priority');
      data.priority = updates.priority;
    }
    if (updates.assignedToId !== undefined) {
      data.assignedToId = updates.assignedToId || null;
      // A role snapshot is captured on assignment, not refreshed from a stale
      // caller's label when the assignment itself has not changed.
      data.assignedToName = data.assignedToId === ticket.assignedToId ? ticket.assignedToName : updates.assignedToName || null;
    }

    const written = await this.prisma.supportTicket.updateMany({ where: { id: ticketId, tenantId: tid, updatedAt: ticket.updatedAt }, data });
    if (written.count !== 1) throw new ConflictException('Ticket changed; reload before updating');
    return { ...ticket, ...data };
  }

  async markRead(ticketId: string, userId: string): Promise<void> {
    await this.prisma.supportTicketRead.upsert({
      where: { ticketId_userId: { ticketId, userId } },
      update: { lastReadAt: new Date() },
      create: { ticketId, userId, lastReadAt: new Date() },
    });
  }
}
