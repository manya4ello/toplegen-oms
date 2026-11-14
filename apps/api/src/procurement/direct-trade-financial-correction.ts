import { BadRequestException } from '@nestjs/common';
import type { DirectTradeRecordItem, DirectTradeRecordLineInput } from './direct-trade-record.types';
export const financialMoneyFields = ['purchaseGoodsAmount', 'purchaseAdditionalCost', 'purchaseTotalAmount', 'saleTotalAmount'] as const;
export type FinancialMoneyField = typeof financialMoneyFields[number];
export interface FinancialFacts extends Partial<Record<FinancialMoneyField, string>> {
  purchaseCurrencyCode?: string; saleCurrencyCode?: string;
  supplierCompanyId?: string; supplierCompanyName?: string;
  customerCompanyId?: string; customerCompanyName?: string;
  lines?: DirectTradeRecordLineInput[];
}
export interface FinancialCorrection { expectedUpdatedAt: string; reason: string; evidenceOnly: true; facts: FinancialFacts }
export type FinancialSnapshot = Pick<DirectTradeRecordItem, FinancialMoneyField | 'id' | 'recordNo' | 'updatedAt' | 'purchaseCurrencyCode' | 'saleCurrencyCode' | 'saleDate' | 'supplierCompanyId' | 'supplierCompanyName' | 'customerCompanyId' | 'customerCompanyName' | 'lines'>;
export interface FinancialCorrectionReceipt { operationKeyHash: string; recordId: string; reason: string; sideEffects: 'none'; before: FinancialSnapshot; after: FinancialSnapshot }
export function financialSnapshot(item: DirectTradeRecordItem): FinancialSnapshot {
  const { id, recordNo, updatedAt, purchaseGoodsAmount, purchaseAdditionalCost, purchaseTotalAmount, purchaseCurrencyCode, saleTotalAmount, saleCurrencyCode, saleDate, supplierCompanyId, supplierCompanyName, customerCompanyId, customerCompanyName, lines } = item;
  return { id, recordNo, updatedAt, purchaseGoodsAmount, purchaseAdditionalCost, purchaseTotalAmount, purchaseCurrencyCode, saleTotalAmount, saleCurrencyCode, saleDate, supplierCompanyId, supplierCompanyName, customerCompanyId, customerCompanyName, lines };
}
const invalid = () => new BadRequestException({ code: 'INVALID_FINANCIAL_CORRECTION', message: 'Provide exact supported financial facts, current version, reason and evidence-only acknowledgement.' });
function money(value: unknown): string {
  const text = typeof value === 'number' && Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER / 100 ? String(value) : value;
  if (typeof text !== 'string' || !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(text)) throw invalid();
  const [whole, fraction = ''] = text.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw invalid();
  return value.trim();
}
const uuid = (value: unknown) => { const id = text(value, 36); if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw invalid(); return id.toLowerCase(); };
export function normalizeFinancialCorrection(raw: FinancialCorrection): FinancialCorrection {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['expectedUpdatedAt','reason','evidenceOnly','facts'].includes(k)) || raw.evidenceOnly !== true || typeof raw.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(raw.expectedUpdatedAt)) || !raw.facts || typeof raw.facts !== 'object' || Array.isArray(raw.facts) || !Object.keys(raw.facts).length) throw invalid();
  const reason = text(raw.reason, 1000); if (reason.length < 5) throw invalid();
  const facts: FinancialFacts = {};
  for (const [key, value] of Object.entries(raw.facts)) {
    if (financialMoneyFields.includes(key as FinancialMoneyField)) facts[key as FinancialMoneyField] = money(value);
    else if (key === 'purchaseCurrencyCode' || key === 'saleCurrencyCode') { const currency = text(value, 3).toUpperCase(); if (!/^[A-Z]{3}$/.test(currency)) throw invalid(); facts[key] = currency; }
    else if (key === 'supplierCompanyId' || key === 'customerCompanyId') facts[key] = uuid(value);
    else if (key === 'supplierCompanyName' || key === 'customerCompanyName') facts[key] = text(value, 300);
    else if (key === 'lines') {
      if (!Array.isArray(value) || !value.length || value.length > 200) throw invalid();
      facts.lines = value.map((line: unknown) => {
        if (!line || typeof line !== 'object' || Array.isArray(line)) throw invalid();
        const input = line as Record<string, unknown>;
        if (Object.keys(input).some(k => !['productId','description','quantity','uom','supplierSku','customerSku','purchaseUnitPrice','saleUnitPrice'].includes(k)) || typeof input.quantity !== 'number' || !Number.isFinite(input.quantity) || input.quantity <= 0) throw invalid();
        const out: DirectTradeRecordLineInput = { description: text(input.description, 1000), quantity: input.quantity, uom: text(input.uom, 50) };
        if (input.productId !== undefined) out.productId = uuid(input.productId);
        for (const k of ['supplierSku','customerSku'] as const) if (input[k] !== undefined) out[k] = text(input[k], 200);
        for (const k of ['purchaseUnitPrice','saleUnitPrice'] as const) if (input[k] !== undefined) { const amount = money(input[k]); const numeric = Number(amount); if (numeric > Number.MAX_SAFE_INTEGER / 100 || money(numeric) !== amount) throw invalid(); out[k] = numeric; }
        return out;
      });
    } else throw invalid();
  }
  return { expectedUpdatedAt: new Date(raw.expectedUpdatedAt).toISOString(), reason, evidenceOnly: true, facts };
}
