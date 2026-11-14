import { computeOrderPipeline } from './portal.service';

describe('FEAT104 ledger-only paid stage', () => {
  it.each([
    ['closed', false, 'pending'], ['closed', true, 'done'],
    ['confirmed', true, 'done'], ['confirmed', false, 'pending'],
    ['cancelled', true, 'pending'],
  ])('%s with paid=%s reports %s', (status, paid, expected) => {
    expect(computeOrderPipeline(String(status), [], Boolean(paid)).find(step => step.key === 'paid')?.state).toBe(expected);
  });
  it('does not invent delivery evidence from a closed order or paid ledger', () => {
    const pipeline = computeOrderPipeline('closed', [], true);
    expect(pipeline.map(step => step.key)).toEqual(['confirmed', 'sourcing', 'production', 'shipped', 'delivered', 'paid']);
    expect(pipeline.find(step => step.key === 'delivered')?.state).toBe('pending');
  });
  it('preserves shipment stages independently from payment', () => {
    const shipments = [{ status: 'delivered_to_customer', etaDate: null }];
    const unpaid = computeOrderPipeline('closed', shipments, false);
    expect(unpaid.find(step => step.key === 'shipped')?.state).toBe('done');
    expect(unpaid.find(step => step.key === 'delivered')?.state).toBe('done');
    expect(unpaid.find(step => step.key === 'paid')?.state).toBe('pending');
    expect(computeOrderPipeline('cancelled', shipments, true).every(step => step.state === 'pending')).toBe(true);
  });
});
