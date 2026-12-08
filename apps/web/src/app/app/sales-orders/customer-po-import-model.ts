export type CustomerPoExecutionAssessment =
  | ''
  | 'not_executed'
  | 'executed'
  | 'unknown';

export interface CustomerPoImportLineState {
  requestedText: string;
  quantity: string;
  uom: string;
  unitPrice: string;
  productId: string;
}

export interface CustomerPoImportFormState {
  customerCompanyId: string;
  customerParty?: string;
  customerTaxId?: string;
  sourceReference: string;
  sourceIssuedAt: string;
  executionAssessment: CustomerPoExecutionAssessment;
  currencyCode: string;
  paymentTerms: string;
  incoterm: string;
  lines: CustomerPoImportLineState[];
}

export interface CustomerPoImportPayload {
  customerCompanyId: string | null;
  customerTaxId?: string;
  sourceReference: string;
  sourceIssuedAt: string;
  executionAssessment: Exclude<CustomerPoExecutionAssessment, ''>;
  currencyCode: string;
  paymentTerms: string;
  incoterm: string;
  lines: Array<{
    productId?: string;
    requestedText: string;
    quantity: number;
    uom: string;
    unitPrice: number;
  }>;
}

export type CustomerPoImportValidationIssue =
  | 'customer'
  | 'sourceReference'
  | 'sourceIssuedAt'
  | 'executionAssessment'
  | 'commercial'
  | 'lines';

export type CustomerPoImportPayloadResult =
  | { ok: true; value: CustomerPoImportPayload }
  | { ok: false; issue: CustomerPoImportValidationIssue };

function parseNumber(value: string): number {
  const source = value.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(source)) return NaN;
  const number = Number(source);
  // Compare decimal values, not binary floating-point digits. Never allow the
  // browser to erase a source digit before the API can validate native precision.
  const normalized = (text: string) => {
    const [mantissa, exponent = '0'] = text.split('e');
    const [whole, fraction = ''] = mantissa!.split('.');
    const digits = `${whole}${fraction}`.replace(/^0+/, '');
    const significant = digits.replace(/0+$/, '');
    return significant ? `${significant}:${fraction.length - Number(exponent) - (digits.length - significant.length)}` : '0';
  };
  return Number.isFinite(number) && normalized(String(number)) === normalized(source)
    ? number
    : NaN;
}

export function buildCustomerPoImportPayload(
  form: CustomerPoImportFormState,
): CustomerPoImportPayloadResult {
  if (!form.customerCompanyId && (!form.customerParty?.trim() || form.executionAssessment !== 'not_executed')) return { ok: false, issue: 'customer' };
  if (!form.sourceReference.trim()) {
    return { ok: false, issue: 'sourceReference' };
  }
  if (!form.sourceIssuedAt) return { ok: false, issue: 'sourceIssuedAt' };
  if (!form.executionAssessment) {
    return { ok: false, issue: 'executionAssessment' };
  }
  const currencyCode = form.currencyCode.trim().toUpperCase();
  if (
    !/^[A-Z]{3}$/.test(currencyCode) ||
    !form.paymentTerms.trim() ||
    !form.incoterm.trim()
  ) {
    return { ok: false, issue: 'commercial' };
  }

  const populatedLines = form.lines.filter((line) => line.requestedText.trim());
  const lines = populatedLines.map((line) => ({
    ...(line.productId ? { productId: line.productId } : {}),
    requestedText: line.requestedText.trim(),
    quantity: parseNumber(line.quantity),
    uom: line.uom.trim(),
    unitPrice: parseNumber(line.unitPrice),
  }));
  if (
    lines.length === 0 ||
    lines.some(
      (line) =>
        !Number.isFinite(line.quantity) ||
        line.quantity <= 0 ||
        !line.uom ||
        !Number.isFinite(line.unitPrice) ||
        line.unitPrice <= 0,
    )
  ) {
    return { ok: false, issue: 'lines' };
  }

  return {
    ok: true,
    value: {
      customerCompanyId: form.customerCompanyId || null,
      ...(form.customerTaxId?.trim() ? {customerTaxId: form.customerTaxId.trim()} : {}),
      sourceReference: form.sourceReference.trim(),
      sourceIssuedAt: form.sourceIssuedAt,
      executionAssessment: form.executionAssessment,
      currencyCode,
      paymentTerms: form.paymentTerms.trim(),
      incoterm: form.incoterm.trim(),
      lines,
    },
  };
}

export interface CustomerPoImportSubmission {
  key: string;
  signature: string;
}

/** Reuse a key only for identical transcription and exact source-file bytes. */
export function resolveCustomerPoImportIdempotencyKey(
  payload: CustomerPoImportPayload,
  sourceFile: {
    name: string;
    size: number;
    mimeType: string;
    hash: string;
  },
  previous: CustomerPoImportSubmission | null,
  createKey: () => string,
): CustomerPoImportSubmission {
  const signature = JSON.stringify({ payload, sourceFile });
  if (previous?.signature === signature) return previous;
  return { key: createKey(), signature };
}
