import { orderDeliveryBlockers } from './delivery-blockers';

const blocker = (code: string) => ({ code, message: code });

describe('delivery blocker ordering (FEAT-138)', () => {
  it('names approval first for the four blockers QT-2026-0004 hit at once', () => {
    const { primary, remaining } = orderDeliveryBlockers([
      blocker('RECIPIENT_NOT_AVAILABLE'),
      blocker('CURRENT_REVISION_PDF_REQUIRED'),
      blocker('CURRENT_REVISION_APPROVAL_REQUIRED'),
      blocker('QUOTATION_NOT_SENDABLE'),
    ]);

    expect(primary?.code).toBe('QUOTATION_NOT_SENDABLE');
    expect(remaining.map((item) => item.code)).toEqual([
      'CURRENT_REVISION_APPROVAL_REQUIRED',
      'CURRENT_REVISION_PDF_REQUIRED',
      'RECIPIENT_NOT_AVAILABLE',
    ]);
  });

  it('puts an in-flight send ahead of everything else', () => {
    const { primary } = orderDeliveryBlockers([
      blocker('CUSTOMER_COMPANY_REQUIRED'),
      blocker('DELIVERY_IN_PROGRESS'),
    ]);

    expect(primary?.code).toBe('DELIVERY_IN_PROGRESS');
  });

  it('keeps an unknown blocker last instead of dropping it', () => {
    const { primary, remaining } = orderDeliveryBlockers([
      blocker('SOMETHING_NEW_FROM_THE_API'),
      blocker('CURRENT_REVISION_PDF_REQUIRED'),
    ]);

    expect(primary?.code).toBe('CURRENT_REVISION_PDF_REQUIRED');
    expect(remaining.map((item) => item.code)).toEqual(['SOMETHING_NEW_FROM_THE_API']);
  });

  it("preserves the API's own order among blockers it does not rank", () => {
    const { primary, remaining } = orderDeliveryBlockers([
      blocker('UNKNOWN_A'),
      blocker('UNKNOWN_B'),
      blocker('UNKNOWN_C'),
    ]);

    expect(primary?.code).toBe('UNKNOWN_A');
    expect(remaining.map((item) => item.code)).toEqual(['UNKNOWN_B', 'UNKNOWN_C']);
  });

  it('reports no primary when nothing blocks the send', () => {
    expect(orderDeliveryBlockers([])).toEqual({ primary: null, remaining: [] });
  });

  it('does not mutate the array it was given', () => {
    const input = [
      blocker('RECIPIENT_NOT_AVAILABLE'),
      blocker('QUOTATION_NOT_SENDABLE'),
    ];
    orderDeliveryBlockers(input);
    expect(input.map((item) => item.code)).toEqual([
      'RECIPIENT_NOT_AVAILABLE',
      'QUOTATION_NOT_SENDABLE',
    ]);
  });
});
