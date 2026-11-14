import { Prisma } from '@prisma/client';
import type { ICountDocument } from './icount.types';

/** Current provider contract: help/methods/doc, doc/info output iCountDocInfo. */
export interface ICountSourceDocument {
  doc_id?: string | number;
  doctype: string;
  docnum: string | number;
  dateissued: string;
  client_id?: string | number;
  client_name?: string;
  currency_code: string;
  totalwithvat?: number | string;
  totalwithvat_currency?: number | string;
  totalpaid?: number | string;
  totalpaid_currency?: number | string;
  remainingsum?: number | string;
  remainingsum_currency?: number | string;
  is_cancelled?: boolean | number | string;
  is_cancellation?: boolean | number | string;
  cancellation_doctype?: string;
  cancellation_docnum?: string | number;
  cancelled_doctype?: string;
  cancelled_docnum?: string | number;
  [key: string]: unknown;
}

const DOC_TYPES: Record<string, number> = {
  invoice: 305, invrec: 320, receipt: 400, refund: 330, deal: 200, offer: 100,
};

export function providerDocType(type: number): string {
  const entry = Object.entries(DOC_TYPES).find(([, code]) => code === type);
  if (!entry) throw new Error('ICOUNT_UNSUPPORTED_DOCUMENT_TYPE');
  return entry[0];
}

export function providerBoolean(value: unknown): boolean | null {
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false') return false;
  return null;
}

export function providerMoney(value: unknown): Prisma.Decimal | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  try {
    const amount = new Prisma.Decimal(value);
    return amount.isFinite() && amount.decimalPlaces() <= 2 ? amount : null;
  } catch { return null; }
}

export interface ICountFinancialState {
  cancellation: 'cancelled' | 'active' | 'unknown';
  payment: 'paid' | 'partial' | 'unpaid' | 'unknown';
  remainingAmount: string | null;
  paidAmount: string | null;
  cancellationDocument: { docType: string; docNo: string } | null;
  cancelledDocument: { docType: string; docNo: string } | null;
}

export function icountFinancialState(raw: unknown): ICountFinancialState {
  const wrapper = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const doc = wrapper.sourceData && typeof wrapper.sourceData === 'object' && !Array.isArray(wrapper.sourceData)
    ? wrapper.sourceData as Record<string, unknown> : wrapper;
  const currency = typeof doc.currency_code === 'string' ? doc.currency_code.toUpperCase() : null;
  const foreign = currency !== 'ILS' && currency !== 'NIS';
  const remaining = currency ? providerMoney(doc[foreign ? 'remainingsum_currency' : 'remainingsum']) : null;
  const paid = currency ? providerMoney(doc[foreign ? 'totalpaid_currency' : 'totalpaid']) : null;
  const cancelled = providerBoolean(doc.is_cancelled);
  const pair = (type: unknown, number: unknown) => typeof type === 'string' && type &&
    (typeof number === 'string' || typeof number === 'number')
    ? { docType: type, docNo: String(number) } : null;
  return {
    cancellation: cancelled === true ? 'cancelled' : cancelled === false ? 'active' : 'unknown',
    payment: remaining && paid && remaining.gte(0) && paid.gte(0)
      ? remaining.isZero() ? paid.gt(0) ? 'paid' : 'unknown' : paid.gt(0) ? 'partial' : 'unpaid' : 'unknown',
    remainingAmount: remaining?.toFixed(2) ?? null,
    paidAmount: paid?.toFixed(2) ?? null,
    cancellationDocument: pair(doc.cancellation_doctype, doc.cancellation_docnum),
    cancelledDocument: pair(doc.cancelled_doctype, doc.cancelled_docnum),
  };
}

export function normalizeICountDocument(source: ICountSourceDocument): ICountDocument {
  if (!source || !/^[a-z_]+$/.test(source.doctype) || !/^\d+$/.test(String(source.docnum))) {
    throw new Error('ICOUNT_INVALID_DOCUMENT_IDENTITY');
  }
  const date = String(source.dateissued).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(new Date(date).getTime()) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('ICOUNT_INVALID_DOCUMENT_DATE');
  }
  const currency = source.currency_code?.toUpperCase();
  if (!currency || !/^[A-Z]{3}$/.test(currency)) throw new Error('ICOUNT_UNKNOWN_DOCUMENT_CURRENCY');
  const total = providerMoney(currency === 'ILS' || currency === 'NIS' ? source.totalwithvat : source.totalwithvat_currency);
  if (!total) throw new Error('ICOUNT_UNKNOWN_DOCUMENT_TOTAL');
  const financial = icountFinancialState(source);
  return {
    doc_id: source.doc_id != null ? String(source.doc_id) : `${source.doctype}:${source.docnum}`,
    doc_no: String(source.docnum),
    doc_type: DOC_TYPES[source.doctype] ?? -1,
    sourceDocType: source.doctype,
    date,
    client_id: source.client_id != null ? String(source.client_id) : undefined,
    client_name: source.client_name,
    currency: currency === 'NIS' ? 'ILS' : currency,
    total_price: total.toFixed(2),
    payment_status: financial.payment,
    sourceStatus: financial.cancellation === 'cancelled' ? 'cancelled' : financial.cancellation === 'active' ? 'issued' : 'unknown',
    sourceData: source,
  };
}
