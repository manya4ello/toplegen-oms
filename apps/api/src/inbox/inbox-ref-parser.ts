/**
 * Parses [ref:TYPE-NUMBER] markers from email/Telegram subject lines.
 *
 * Format: [ref:RFQ-2026-0042]  or  [ref:SO-2026-0001]
 * Supported types: rfq, inq (supplier inquiry), so (sales order),
 * po (purchase order), sh (shipment), cl (claim)
 */

export interface ParsedRef {
  raw: string; // full match e.g. "[ref:RFQ-2026-0042]"
  entityType: EntityRefType;
  entityRef: string; // e.g. "RFQ-2026-0042"
}

export type EntityRefType =
  | 'rfq'
  | 'supplier_inquiry'
  | 'sales_order'
  | 'purchase_order'
  | 'shipment'
  | 'claim';

const PREFIX_MAP: Record<string, EntityRefType> = {
  RFQ: 'rfq',
  INQ: 'supplier_inquiry',
  SO: 'sales_order',
  PO: 'purchase_order',
  SH: 'shipment',
  CL: 'claim',
};

const REF_PATTERN = /\[ref:([A-Z]{2,3}-[\w-]+)\]/gi;

export function parseRefMarker(subject: string): ParsedRef | null {
  const matches = [...subject.matchAll(REF_PATTERN)];
  if (!matches.length) return null;

  // Take the last match (most specific if multiple)
  const match = matches[matches.length - 1]!;
  const entityRef = match[1]!.toUpperCase();
  const prefix = entityRef.split('-')[0] ?? '';
  const entityType = PREFIX_MAP[prefix];

  if (!entityType) return null;

  return { raw: match[0], entityType, entityRef };
}

/**
 * Appends a ref marker to a subject line if not already present.
 * "Re: Disc order" + "RFQ-2026-0042" → "Re: Disc order [ref:RFQ-2026-0042]"
 */
export function appendRefMarker(subject: string, entityRef: string): string {
  const marker = `[ref:${entityRef.toUpperCase()}]`;
  if (subject.toLowerCase().includes(marker.toLowerCase())) return subject;
  return `${subject} ${marker}`.trim();
}
