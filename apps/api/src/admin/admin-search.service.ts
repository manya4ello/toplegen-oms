import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';

// FEAT-095 — multi-entity search for the internal portal ⌘K palette.
// Returns up to 5 matches per group across Tenants / Applications / Tickets /
// Staff. Case-insensitive `contains` on the natural human keys (name, email,
// login, ticket #, etc).

const RESULT_LIMIT = 5;

export const SEARCH_TYPES = ['tenants', 'applications', 'tickets', 'staff'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface TenantHit {
  id: string;
  name: string;
  slug: string;
  status: string;
  plan: string;
}

export interface ApplicationHit {
  id: string;
  companyName: string;
  email: string;
  status: string;
}

export interface TicketHit {
  id: string;
  ticketNo: string;
  subject: string;
  priority: string;
  status: string;
}

export interface StaffHit {
  id: string;
  login: string;
  displayName: string;
  role: string;
  isActive: boolean;
}

export interface SearchResponse {
  tenants: TenantHit[];
  applications: ApplicationHit[];
  tickets: TicketHit[];
  staff: StaffHit[];
}

@Injectable()
export class AdminSearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async search(rawQuery: string, types?: SearchType[]): Promise<SearchResponse> {
    const q = rawQuery.trim();
    const want = (t: SearchType) => !types || types.length === 0 || types.includes(t);

    const [tenants, applications, tickets, staff] = await Promise.all([
      want('tenants') ? this.searchTenants(q) : Promise.resolve<TenantHit[]>([]),
      want('applications') ? this.searchApplications(q) : Promise.resolve<ApplicationHit[]>([]),
      want('tickets') ? this.searchTickets(q) : Promise.resolve<TicketHit[]>([]),
      want('staff') ? this.searchStaff(q) : Promise.resolve<StaffHit[]>([]),
    ]);

    return { tenants, applications, tickets, staff };
  }

  private async searchTenants(q: string): Promise<TenantHit[]> {
    if (!this.prisma.connectionEnabled) return [];
    return this.prisma.tenant
      .findMany({
        where: {
          OR: [
            { name: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: RESULT_LIMIT,
        select: { id: true, name: true, slug: true, status: true, plan: true },
        orderBy: { createdAt: 'desc' },
      })
      .catch(() => []);
  }

  private async searchApplications(q: string): Promise<ApplicationHit[]> {
    if (!this.prisma.connectionEnabled) return [];
    return this.prisma.tenantApplication
      .findMany({
        where: {
          OR: [
            { companyName: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: RESULT_LIMIT,
        select: { id: true, companyName: true, email: true, status: true },
        orderBy: { createdAt: 'desc' },
      })
      .catch(() => []);
  }

  private async searchTickets(q: string): Promise<TicketHit[]> {
    if (!this.prisma.connectionEnabled) return [];
    // BUG-131/U2: internal platform search spans ALL tenants' tickets — run
    // unscoped so the future global tenant-guard never narrows it to the
    // request's (first-tenant) context. No-op while the guard is off.
    return this.tenantContext.runUnscoped(() =>
      this.prisma.supportTicket
      .findMany({
        where: {
          OR: [
            { subject: { contains: q, mode: 'insensitive' } },
            { ticketNo: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: RESULT_LIMIT,
        select: { id: true, ticketNo: true, subject: true, priority: true, status: true },
        orderBy: { updatedAt: 'desc' },
      })
      .catch(() => []),
    );
  }

  private async searchStaff(q: string): Promise<StaffHit[]> {
    if (!this.prisma.connectionEnabled) return [];
    return this.prisma.internalStaff
      .findMany({
        where: {
          OR: [
            { login: { contains: q, mode: 'insensitive' } },
            { displayName: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: RESULT_LIMIT,
        select: { id: true, login: true, displayName: true, role: true, isActive: true },
        orderBy: { createdAt: 'asc' },
      })
      .catch(() => []);
  }
}
