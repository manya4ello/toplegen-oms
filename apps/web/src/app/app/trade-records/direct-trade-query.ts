export const DIRECT_TRADE_SORTS = [
  "created_desc",
  "created_asc",
  "record_asc",
  "record_desc",
  "purchase_date_desc",
  "purchase_date_asc",
  "supplier_asc",
  "arrival_asc",
  "arrival_desc",
] as const;

export type DirectTradeSort = (typeof DIRECT_TRADE_SORTS)[number];
