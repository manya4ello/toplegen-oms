import {
  quotationStatusAxesConflict,
  quotationStatusAxesConflictMessage,
} from './quotation-status-axes';

describe('quotation status axes (FEAT-138)', () => {
  it('refuses the QT-2026-0004 state: a draft quotation whose document says sent', () => {
    expect(quotationStatusAxesConflict('draft', 'sent')).toBe(true);
  });

  it('refuses acceptance recorded while approval is still pending', () => {
    expect(quotationStatusAxesConflict('pending_approval', 'accepted')).toBe(
      true,
    );
  });

  it('refuses acceptance against a quotation that already ended', () => {
    expect(quotationStatusAxesConflict('rejected', 'accepted')).toBe(true);
    expect(quotationStatusAxesConflict('expired', 'accepted')).toBe(true);
  });

  it('allows issuing a PDF from a draft — reading one over is ordinary work', () => {
    expect(quotationStatusAxesConflict('draft', 'issued')).toBe(false);
    expect(quotationStatusAxesConflict('pending_approval', 'issued')).toBe(
      false,
    );
  });

  it('allows every point of the happy path', () => {
    expect(quotationStatusAxesConflict('draft', 'draft')).toBe(false);
    expect(quotationStatusAxesConflict('approved', 'issued')).toBe(false);
    expect(quotationStatusAxesConflict('approved', 'sent')).toBe(false);
    expect(quotationStatusAxesConflict('sent', 'sent')).toBe(false);
    expect(quotationStatusAxesConflict('accepted', 'accepted')).toBe(false);
  });

  it('allows the document status to lag behind the quotation', () => {
    // The delivery pipeline updates it; bookkeeping lag is not a contradiction.
    expect(quotationStatusAxesConflict('sent', 'issued')).toBe(false);
    expect(quotationStatusAxesConflict('accepted', 'sent')).toBe(false);
  });

  it('does not invent a conflict from a status it does not know', () => {
    expect(quotationStatusAxesConflict('some_new_status', 'sent')).toBe(false);
    expect(quotationStatusAxesConflict('draft', 'some_new_status')).toBe(false);
  });

  it('names both statuses in the refusal so the operator knows what to fix', () => {
    const message = quotationStatusAxesConflictMessage('draft', 'sent');
    expect(message).toContain('draft');
    expect(message).toContain('sent');
  });
});
