import { randomUUID } from 'node:crypto';
import { actionHash, parsePrepare, parseConfirm } from './inventory-agent-actions.contract';

const count = () => ({ kind: 'inventory.current_balance', operationId: randomUUID(), mode: 'current_balance',
  sourceReference: 'Synthetic observation', observedAt: '2026-10-15T10:00:00Z',
  lines: [{ productId: randomUUID(), uom: 'PCS', countedQuantity: 8, wholeProductAcknowledged: true }],
  excludedProductIds: [], kits: [] });
describe('BUG-238 strict agent action contract', () => {
  it('requires explicit whole-product scope instead of silently accepting a lot count', () => {
    const input = count(); delete (input.lines[0] as any).wholeProductAcknowledged;
    expect(() => parsePrepare(input)).toThrow();
  });
  it.each([NaN, Infinity, -1, '8', null])('rejects invalid quantity %s', (quantity) => {
    const input = count(); (input.lines[0] as any).countedQuantity = quantity;
    expect(() => parsePrepare(input)).toThrow();
  });
  it('rejects caller supplied tenant or actor context', () => {
    expect(() => parsePrepare({ ...count(), tenantId: 'other' })).toThrow();
    expect(() => parsePrepare({ ...count(), actorUserId: randomUUID() })).toThrow();
  });
  it('normalizes units and explicit date without changing counted quantity', () => {
    expect(parsePrepare(count())).toMatchObject({ observedAt: '2026-10-15T10:00:00.000Z', lines: [{ uom: 'pcs', countedQuantity: 8 }] });
  });
  it('requires a canonical product code and explicit active flag', () => {
    expect(() => parsePrepare({ kind: 'product.create', operationId: randomUUID(), product: { defaultName: 'P', baseUom: 'pcs', isActive: true } })).toThrow();
  });
  it('cannot confirm an unacknowledged or mutated preview', () => {
    expect(() => parseConfirm({ operationId: randomUUID(), previewHash: 'a'.repeat(64), confirmed: false })).toThrow();
    expect(() => parseConfirm({ operationId: randomUUID(), previewHash: 'wrong', confirmed: true })).toThrow();
  });
  it('hashes object key order consistently while preserving array order', () => {
    expect(actionHash({ a: 1, b: 2 })).toBe(actionHash({ b: 2, a: 1 }));
    expect(actionHash([1, 2])).not.toBe(actionHash([2, 1]));
  });
});
