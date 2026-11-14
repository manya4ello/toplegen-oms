import type { QuotationPricingPreview } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';

export type QuotationDetailCopy = Dict['pages']['quotationDetail'];

const DATE_LOCALE: Record<Locale, string> = {
  ru: 'ru-RU',
  en: 'en-GB',
  he: 'he-IL',
};

export function quotationPageCapabilities(permissions: string[]) {
  const granted = new Set(permissions);
  const canManageQuotation = granted.has('quotation.manage');
  const canGenerateDocuments = canManageQuotation;
  return {
    canManageQuotation,
    canDeliverQuotation:
      canManageQuotation && granted.has('email.send'),
    canGenerateDocuments,
    canMarkDocumentsSent: false,
    canEditLinkedDocuments: canManageQuotation,
    canConvertToOrder:
      granted.has('quotation.read') && granted.has('sales_order.manage'),
    canReadSalesOrder: granted.has('sales_order.read'),
    canReadRfq: granted.has('rfq.read'),
  } as const;
}

export function replaceCopyToken(
  value: string,
  token: string,
  replacement: string | number,
): string {
  return value.replace(`{${token}}`, String(replacement));
}

export function formatQuotationDate(
  value: string,
  locale: Locale,
  includeTime = false,
): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    dateStyle: 'medium',
    ...(includeTime ? { timeStyle: 'short' as const } : {}),
  }).format(new Date(value));
}

export function formatQuotationNumber(
  value: number,
  locale: Locale,
  maximumFractionDigits = 2,
): string {
  return new Intl.NumberFormat(DATE_LOCALE[locale], {
    maximumFractionDigits,
  }).format(value);
}

export function formatQuotationMoney(value: string, locale: Locale): string {
  const match = /^([A-Z]{3})\s+(-?\d+(?:\.\d+)?)$/.exec(value.trim());
  const currency = match?.[1];
  const amountText = match?.[2];
  if (currency === undefined || amountText === undefined) return value;
  const amount = Number(amountText);
  if (!Number.isFinite(amount)) return value;
  return new Intl.NumberFormat(DATE_LOCALE[locale], {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
  }).format(amount);
}

function moneyAmount(value: string): number | null {
  const match = /-?\d+(?:\.\d+)?/.exec(value.replace(/,/g, ''));
  if (!match) return null;
  const amount = Number(match[0]);
  return Number.isFinite(amount) ? amount : null;
}

export function quotationApprovalPolicyCopy(
  preview: QuotationPricingPreview,
  copy: QuotationDetailCopy,
): { reasons: string[]; recommendation: string } {
  if (!preview.approvalRequired) {
    return {
      reasons: [copy.approvalReasonWithin],
      recommendation: copy.approvalRecommendationDirect,
    };
  }

  const reasons: string[] = [];
  if (preview.thinLinesCount > 0) reasons.push(copy.approvalReasonThin);
  if (preview.watchLinesCount >= 2) reasons.push(copy.approvalReasonWatch);
  if ((moneyAmount(preview.totalAmount) ?? 0) >= 1000) {
    reasons.push(copy.approvalReasonTotal);
  }
  if (reasons.length === 0) reasons.push(copy.approvalPolicyRequired);
  return {
    reasons,
    recommendation: copy.approvalRecommendationRequest,
  };
}

export function localizedQuotationTimelineLabel(
  label: string,
  copy: QuotationDetailCopy,
): string {
  if (label === 'Quotation created') return copy.timelineCopy.quotationCreated;
  if (label === 'Quotation created from RFQ') {
    return copy.timelineCopy.quotationCreatedFromRfq;
  }
  if (label === 'Quotation accepted by customer') {
    return copy.timelineCopy.quotationAccepted;
  }

  const revisionCreated = /^Revision (\d+) created$/.exec(label)?.[1];
  if (revisionCreated !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.revisionCreated,
      'revision',
      revisionCreated,
    );
  }
  const revisionSent = /^Revision (\d+) sent to customer$/.exec(label)?.[1];
  if (revisionSent !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.revisionSent,
      'revision',
      revisionSent,
    );
  }
  const revisionDelivered = /^Revision (\d+) delivered to customer$/.exec(
    label,
  )?.[1];
  if (revisionDelivered !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.revisionDelivered,
      'revision',
      revisionDelivered,
    );
  }
  const orderNumber = /^Converted to sales order (.+)$/.exec(label)?.[1];
  if (orderNumber !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.convertedToOrder,
      'number',
      orderNumber,
    );
  }
  const recalculated = /^Pricing recalculated for revision (\d+)$/.exec(
    label,
  )?.[1];
  if (recalculated !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.pricingRecalculated,
      'revision',
      recalculated,
    );
  }
  const rowsUpdated = /^Rows updated on revision (\d+)(?:\s+.*)?$/.exec(
    label,
  )?.[1];
  if (rowsUpdated !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.rowsUpdated,
      'revision',
      rowsUpdated,
    );
  }
  const validityDate = /^Validity updated to (.+)$/.exec(label)?.[1];
  if (validityDate !== undefined) {
    return replaceCopyToken(
      copy.timelineCopy.validityUpdated,
      'date',
      validityDate,
    );
  }
  return label;
}

export function localizedQuotationCustomerMessage(
  message: string,
  copy: QuotationDetailCopy,
): string {
  return message === 'Prepare commercial text and confirm validity before send.'
    ? copy.prepareCommercialText
    : message;
}
