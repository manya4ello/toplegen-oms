/**
 * FEAT-082 — Saved views shapes.
 *
 * Each LIST_VIEW page (RFQs, Orders, Quotations, ...) lets the user save
 * the current filter+sort combination as a named view. Saved views appear
 * as tabs above the table.
 */

export type SavedViewScope = 'private' | 'team' | 'everyone';

export const VALID_ENTITY_TYPES = [
  'rfqs',
  'sales-orders',
  'quotations',
  'companies',
  'products',
  'shipments',
  'purchase-orders',
  'claims',
  'inventory-movements',
  'trials',
  'support',
] as const;

export type SavedViewEntityType = (typeof VALID_ENTITY_TYPES)[number];

export interface SavedViewRecord {
  id: string;
  entityType: string;
  name: string;
  scope: SavedViewScope;
  /** Filter state — usually URL query params like { q?, status?, ... } */
  filters: Record<string, string>;
  /** Sort param: "field:asc" or "field:desc" */
  sort: string | null;
  position: number;
  isDefault: boolean;
  isMine: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSavedViewRequest {
  entityType: string;
  name: string;
  scope?: SavedViewScope;
  filters?: Record<string, string>;
  sort?: string | null;
  isDefault?: boolean;
}

export interface UpdateSavedViewRequest {
  name?: string;
  scope?: SavedViewScope;
  filters?: Record<string, string>;
  sort?: string | null;
  isDefault?: boolean;
  position?: number;
}
