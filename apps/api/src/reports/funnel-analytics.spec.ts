import {
  sentVersion,
  funnelAnalytics,
  type FunnelEvent,
} from './funnel-analytics';
it('uses evidence of sending before the cutoff and prices the last sent revision', () => {
  const versions = [
    { sentAt: '2026-01-10', totalAmount: 'USD 12' },
    { sentAt: '2026-02-01', totalAmount: 'USD 20' },
  ];
  expect(
    sentVersion(
      versions,
      null,
      'USD 99',
      'USD',
      '2026-01-31',
    )?.amount?.toFixed(),
  ).toBe('12');
  expect(sentVersion(versions, null, 'USD 99', 'USD', '2025-12-31')).toBeNull();
});
it('separates unknown values, document counts and elapsed time', () => {
  const e = {
    stage: 'quote',
    manager: 'A',
    company: 'Buyer',
    amount: null,
    days: 2,
    loss: null,
  } as FunnelEvent;
  const r = funnelAnalytics([e, { ...e, amount: '12', days: 4 }], 'manager');
  expect(r.groups[0]?.stages[1]).toMatchObject({
    count: 2,
    unknown: 1,
    amount: '12',
    days: 3,
  });
});
