import {
  allocationAvailability,
  stockWriteAvailability,
} from './stock-write-availability';

const CAN_WRITE = ['inventory.read', 'inventory.write'];
const READ_ONLY = ['inventory.read', 'shipment.read', 'purchase_order.read'];

describe('who may change stock from this page', () => {
  it('lets a warehouse-acting role through', () => {
    expect(stockWriteAvailability(CAN_WRITE)).toBe('available');
  });

  it('blocks a role that can only look at the warehouse', () => {
    // Four roles keep inventory.read and lose the ability to write stock off:
    // commercial director, sales manager, accountant, technologist.
    expect(stockWriteAvailability(READ_ONLY)).toBe('blocked_by_permission');
  });

  it('does not accept a shipment permission as a warehouse write', () => {
    // The allocation route used to take shipment.write for this, which holds
    // only while the two role sets coincide.
    expect(stockWriteAvailability(['inventory.read', 'shipment.write'])).toBe(
      'blocked_by_permission',
    );
  });

  it('tells someone who may not allocate that, not that the warehouse is empty', () => {
    expect(allocationAvailability(READ_ONLY, 0)).toBe('blocked_by_permission');
    expect(allocationAvailability(READ_ONLY, 12)).toBe('blocked_by_permission');
  });

  it('falls back to the empty warehouse once the permission is there', () => {
    expect(allocationAvailability(CAN_WRITE, 0)).toBe('blocked_by_stock');
    expect(allocationAvailability(CAN_WRITE, 1)).toBe('available');
  });

  it('treats a missing permission list as no permission', () => {
    expect(stockWriteAvailability([])).toBe('blocked_by_permission');
  });
});
