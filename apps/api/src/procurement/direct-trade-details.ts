import { BadRequestException } from '@nestjs/common';
import { DIRECT_TRADE_TRACKING_STAGES } from './direct-trade-record.types';

export const DIRECT_TRADE_DETAIL_LIMITS = {
  customerCompanyName: 300, purchaseReference: 200, purchaseDate: 10, saleReference: 200, saleDate: 10,
  incoterm: 100, carrierName: 150, trackingRef: 200, notes: 30000,
  expectedArrivalDate: 10, trackingStage: 40,
} as const;
export type DirectTradeDetails = Partial<Record<keyof typeof DIRECT_TRADE_DETAIL_LIMITS, string | null>> & {
  saleCurrencyCode?: string | null;
  saleTotalAmount?: string | number | null;
};
export type NormalizedDirectTradeDetails = Partial<Record<keyof typeof DIRECT_TRADE_DETAIL_LIMITS, string | null>> & {
  saleCurrencyCode?: string;
  saleTotalAmount?: string;
};
export interface UpdateDirectTradeDetailsRequest {
  expectedUpdatedAt: string;
  reason: string;
  details: DirectTradeDetails;
}

export interface CorrectDirectTradeBuyerNameRequest {
  expectedUpdatedAt: string;
  reason: string;
  customerCompanyName: string;
}

export function buyerNameCorrectionDetails(raw: CorrectDirectTradeBuyerNameRequest): UpdateDirectTradeDetailsRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
    Object.keys(raw).some(key => !['expectedUpdatedAt', 'reason', 'customerCompanyName'].includes(key))) {
    throw new BadRequestException('Supply only expectedUpdatedAt, reason and customerCompanyName.');
  }
  return { expectedUpdatedAt: raw.expectedUpdatedAt, reason: raw.reason, details: { customerCompanyName: raw.customerCompanyName } };
}

export function historicalPartyCorrection(field: string) {
  return new BadRequestException({ code: 'DIRECT_TRADE_PARTY_CORRECTION_REQUIRED', field,
    message: `Correct historical ${field} using financial-correction with expectedUpdatedAt, reason and evidenceOnly: true.`,
    supportedEndpoint: '/direct-trade-records/:id/financial-correction' });
}

export function normalizeDirectTradeDetails(raw: UpdateDirectTradeDetailsRequest): Omit<UpdateDirectTradeDetailsRequest, 'details'> & { details: NormalizedDirectTradeDetails } {
  const invalid = () => new BadRequestException({ code: 'INVALID_DIRECT_TRADE_DETAILS', message: 'Provide the current version, a reason (5–1000 characters), and supported detail fields.' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['expectedUpdatedAt', 'reason', 'details'].includes(key))
    || typeof raw.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(raw.expectedUpdatedAt))
    || typeof raw.reason !== 'string' || raw.reason.trim().length < 5 || raw.reason.length > 1000
    || !raw.details || typeof raw.details !== 'object' || Array.isArray(raw.details)
    || !Object.keys(raw.details).length) throw invalid();
  const details: NormalizedDirectTradeDetails = {};
  for (const [key, value] of Object.entries(raw.details)) {
    if (key === 'saleTotalAmount') {
      const text = typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER / 100
        ? value.toString() : value;
      if (typeof text !== 'string' || !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(text)) throw invalid();
      const [whole, fraction = ''] = text.split('.');
      details.saleTotalAmount = `${whole}.${fraction.padEnd(2, '0')}`;
      continue;
    }
    if (key === 'saleCurrencyCode') {
      if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value.trim().toUpperCase())) throw invalid();
      details.saleCurrencyCode = value.trim().toUpperCase();
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(DIRECT_TRADE_DETAIL_LIMITS, key)) throw invalid();
    const field = key as keyof typeof DIRECT_TRADE_DETAIL_LIMITS;
    if (value !== null && typeof value !== 'string') throw invalid();
    const text = value?.trim() || null;
    if (field === 'customerCompanyName' && !text) {
      throw new BadRequestException({ code: 'INVALID_BUYER_NAME', message: 'customerCompanyName must be a nonempty buyer name.' });
    }
    if (text && text.length > DIRECT_TRADE_DETAIL_LIMITS[field]) throw invalid();
    if (text && field === 'trackingStage' && !DIRECT_TRADE_TRACKING_STAGES.includes(text as typeof DIRECT_TRADE_TRACKING_STAGES[number])) throw invalid();
    if (text && (field === 'purchaseDate' || field === 'saleDate' || field === 'expectedArrivalDate')) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw invalid();
      const date = new Date(`${text}T00:00:00.000Z`);
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) throw invalid();
    }
    details[field] = text;
  }
  if (details.saleCurrencyCode !== undefined && details.saleTotalAmount === undefined) throw invalid();
  return { expectedUpdatedAt: new Date(raw.expectedUpdatedAt).toISOString(), reason: raw.reason.trim(), details };
}
