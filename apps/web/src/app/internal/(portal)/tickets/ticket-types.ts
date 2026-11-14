// FEAT-093 — shared types between server page and client components.
// Mirrors the SupportTicket payload returned by /admin/tickets and
// /admin/tickets/:id.

export interface TicketListItem {
  id: string;
  tenantId: string;
  ticketNo: string;
  subject: string;
  priority: string;
  status: string;
  category: string;
  createdByName: string;
  createdByRole: string;
  assignedToId?: string | null;
  assignedToName: string | null;
  linkedEntityLabel: string | null;
  messageCount: number;
  hasUnread: boolean;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TicketMessage {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: string;
  body: string;
  isInternal: boolean;
  createdAt: string;
}

export interface TicketDetail extends TicketListItem {
  description: string | null;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  messages: TicketMessage[];
}

export interface StaffOption {
  id: string;
  login: string;
  displayName: string;
  role: string;
  isActive: boolean;
}

export const TICKET_STATUSES = ['new', 'in_progress', 'pending', 'resolved', 'closed'] as const;
export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const TICKET_CATEGORIES = [
  'onboarding',
  'technical',
  'billing',
  'order',
  'product',
  'other',
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

const OPEN_STATUSES: ReadonlySet<string> = new Set(['new', 'in_progress', 'pending']);
export function isOpenStatus(status: string): boolean {
  return OPEN_STATUSES.has(status);
}
