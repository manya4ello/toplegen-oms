import {
  RECEIVABLE_PO_STATUSES,
  receiptImportAvailability,
} from './receipt-import-availability';

describe('receipt import availability (FEAT-133)', () => {
  it('offers the import in every status the server will accept', () => {
    for (const status of RECEIVABLE_PO_STATUSES) {
      expect(receiptImportAvailability(true, status)).toEqual({
        kind: 'available',
      });
    }
  });

  it('names the status in the way instead of vanishing', () => {
    // The reported symptom: on a non-receivable order the control disappeared
    // entirely, and the operator concluded the feature did not exist.
    for (const status of ['draft', 'received', 'cancelled', 'closed']) {
      expect(receiptImportAvailability(true, status)).toEqual({
        kind: 'blocked_by_status',
        status,
      });
    }
  });

  it('stays hidden without the permission', () => {
    // Not a state the operator can act on; naming it would be noise.
    expect(receiptImportAvailability(false, 'sent')).toEqual({ kind: 'hidden' });
    expect(receiptImportAvailability(false, 'draft')).toEqual({ kind: 'hidden' });
  });

  it('treats a missing or blank status as blocked, never as available', () => {
    for (const status of [null, undefined, '', '   ']) {
      expect(receiptImportAvailability(true, status).kind).toBe(
        'blocked_by_status',
      );
    }
  });

  it('pins the list the server enforces', () => {
    // Mirrors RECEIVABLE_STATUSES in
    // apps/api/src/procurement/purchase-order-receipt-import.service.ts.
    // If one side changes, this fails rather than the operator meeting a
    // control that errors on submit.
    expect([...RECEIVABLE_PO_STATUSES]).toEqual([
      'sent',
      'confirmed',
      'confirmed_by_supplier',
      'partial_ready',
      'in_transit',
      'partially_received',
    ]);
  });
});
