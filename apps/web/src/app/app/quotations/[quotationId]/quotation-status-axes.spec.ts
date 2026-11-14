import { quotationStatusAxesConflict } from './quotation-status-axes';

describe('quotation status axes (FEAT-138)', () => {
  it('flags the QT-2026-0004 case: a draft quotation whose document says sent', () => {
    expect(quotationStatusAxesConflict('draft', 'sent')).toBe(true);
  });

  it('flags a document accepted while approval is still pending', () => {
    expect(quotationStatusAxesConflict('pending_approval', 'accepted')).toBe(true);
  });

  it('flags acceptance recorded against a rejected or expired quotation', () => {
    expect(quotationStatusAxesConflict('rejected', 'accepted')).toBe(true);
    expect(quotationStatusAxesConflict('expired', 'accepted')).toBe(true);
  });

  it('leaves a PDF issued from a draft alone — reading over a draft is normal', () => {
    expect(quotationStatusAxesConflict('draft', 'issued')).toBe(false);
    expect(quotationStatusAxesConflict('pending_approval', 'issued')).toBe(false);
  });

  it('accepts the axes agreeing at every point of the happy path', () => {
    expect(quotationStatusAxesConflict('draft', 'draft')).toBe(false);
    expect(quotationStatusAxesConflict('approved', 'issued')).toBe(false);
    expect(quotationStatusAxesConflict('sent', 'sent')).toBe(false);
    expect(quotationStatusAxesConflict('accepted', 'accepted')).toBe(false);
  });

  it('does not flag a sent quotation whose document lags behind', () => {
    // The reverse direction is ordinary bookkeeping lag, not a contradiction:
    // the document status is updated by the delivery pipeline, not by hand.
    expect(quotationStatusAxesConflict('sent', 'issued')).toBe(false);
    expect(quotationStatusAxesConflict('accepted', 'sent')).toBe(false);
  });

  it('does not invent a conflict from a status it does not know', () => {
    expect(quotationStatusAxesConflict('some_new_status', 'sent')).toBe(false);
    expect(quotationStatusAxesConflict('draft', 'some_new_status')).toBe(false);
  });
});
