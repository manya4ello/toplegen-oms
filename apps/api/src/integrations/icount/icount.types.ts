// ── iCount API v3 type definitions ────────────────────────────────────────────

export interface ICountCredentials {
  cid?: string;      // Required for auth/login; optional account name with a Bearer token.
  user?: string;     // username (not needed when apiToken is provided)
  pass?: string;     // password (not needed when apiToken is provided)
  apiToken?: string; // Bearer access token, separate from the session SID.
}

export interface ICountAuthResponse {
  status: boolean;
  sid: string;
  user_id?: number;
  user_name?: string;
  reason?: string;
}

export interface ICountBaseResponse {
  status: boolean;
  reason?: string;
}

// ── Clients ───────────────────────────────────────────────────────────────────

export interface ICountClient {
  client_id: string;
  client_name: string;
  company_name?: string;      // display name (often same as client_name)
  custom_client_id?: string;
  email?: string;
  client_email?: string;
  phone?: string;
  mobile?: string;
  address?: string;
  city?: string;
  country?: string;
  vat_id?: string;            // taxId (actual field name from API)
  vat_number?: string;        // taxId (legacy alias)
  business_name?: string;
  contact_person?: string;
  notes?: string;
  active?: boolean | string;
}

export interface ICountClientListResponse extends ICountBaseResponse {
  clients?: ICountClient[] | Record<string, ICountClient>;
}

export interface ICountClientDetailResponse extends ICountBaseResponse {
  client?: ICountClient;
}

// ── Suppliers ─────────────────────────────────────────────────────────────────

export interface ICountSupplier {
  supplier_id: string;
  supplier_name: string;
  supplier_email?: string;
  phone?: string;
  mobile?: string;
  address?: string;
  city?: string;
  country?: string;
  vat_number?: string;
  contact_person?: string;
  notes?: string;
  active?: boolean | string;
}

export interface ICountSupplierListResponse extends ICountBaseResponse {
  suppliers?: ICountSupplier[] | Record<string, ICountSupplier>;
}

// ── Items (products) ──────────────────────────────────────────────────────────

export interface ICountItem {
  item_id: string;
  item_name: string;
  sku?: string;               // maps to internalCode
  description?: string;
  price?: number | string;
  currency?: string;
  unit?: string;              // unit of measure
  category?: string;
  vat_type?: number;          // 0=exempt, 1=standard
  active?: boolean | string;
}

export interface ICountItemListResponse extends ICountBaseResponse {
  items?: ICountItem[] | Record<string, ICountItem>;
}

// ── Documents ─────────────────────────────────────────────────────────────────

/** iCount document type codes */
export const ICountDocType = {
  PROFORMA: 100,
  INVOICE: 200,
  TAX_INVOICE: 305,
  TAX_INVOICE_RECEIPT: 320,
  RECEIPT: 400,
  CREDIT_NOTE: 330,
} as const;

export type ICountDocTypeValue = (typeof ICountDocType)[keyof typeof ICountDocType];

export interface ICountDocLine {
  item_id?: string;
  description: string;
  quantity: number;
  price: number;
  currency?: string;
  vat_type?: number;
}

export interface ICountDocument {
  doc_id: string;
  doc_no: string;
  doc_type: number;
  client_id?: string;
  client_name?: string;
  date: string;               // YYYY-MM-DD
  due_date?: string;
  total_price: number | string;
  vat_sum?: number | string;
  currency?: string;
  payment_status?: string;    // paid | unpaid | partial
  lang?: string;
  notes?: string;
  doc_url?: string;           // PDF URL
  lines?: ICountDocLine[];
  sourceDocType?: string;
  sourceStatus?: 'issued' | 'cancelled' | 'unknown';
  sourceData?: import('./icount-document').ICountSourceDocument;
}

export interface ICountDocListResponse extends ICountBaseResponse {
  docs?: ICountDocument[] | Record<string, ICountDocument>;
  /** Exact end date captured when the source search began, even across midnight. */
  scanThroughDate?: string;
}

export interface ICountDocCreateResponse extends ICountBaseResponse {
  doc_id?: string;
  doc_no?: string;
  doc_url?: string;
}

// ── Create document request ───────────────────────────────────────────────────

export interface ICountCreateDocRequest {
  doc_type: ICountDocTypeValue;
  client_id?: string;
  client_name?: string;
  currency?: string;
  lang?: string;
  notes?: string;
  items: ICountDocLine[];
  payment_type?: number;    // 0=none/deferred, 1=cash, 2=check, 3=bank_transfer, 4=credit_card
}
