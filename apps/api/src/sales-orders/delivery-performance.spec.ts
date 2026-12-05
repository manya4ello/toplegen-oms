import { Prisma } from '@prisma/client';
import {
  deliveryIndicators,
  deliveryOutcome,
  governingPromise,
  type PromiseVersion,
} from './delivery-performance';

const date = (value: string) => new Date(value + 'T12:00:00Z');
const base: PromiseVersion = {
  revision: 1,
  agreedOn: '2026-09-01',
  dueDate: '2026-09-08',
  timeZone: 'Asia/Jerusalem',
  recordedAt: date('2026-09-01'),
  lines: [
    { id: 'a', productId: 'p', description: 'Flange', quantity: '2', uom: 'pcs', releaseCriteria: null },
    { id: 'b', productId: 'q', description: 'Fluid', quantity: '0.5', uom: 'l', releaseCriteria: null },
  ],
};
const proof = (orderLineId: string, amount: string, uom: string, receivedOn = '2026-09-08') => ({
  orderLineId,
  productId: orderLineId === 'a' ? 'p' : 'q',
  quantity: new Prisma.Decimal(amount),
  uom,
  receivedOn,
});

it('freezes the governing revision when the contractual local day elapses', () => {
  const rescheduled = { ...base, revision: 2, dueDate: '2026-09-17', recordedAt: date('2026-09-08') };
  const retroactive = {
    ...rescheduled,
    revision: 3,
    dueDate: '2026-10-01',
    recordedAt: new Date('2026-09-17T22:00:00Z'),
  };
  expect(governingPromise([base, rescheduled, retroactive], date('2026-12-01'))).toEqual(rescheduled);
});
it('requires all lines and units, combines split deliveries and counts the order once', () => {
  expect(
    deliveryOutcome(base, [proof('a', '1', 'pcs'), proof('a', '1', 'pcs'), proof('b', '0.5', 'l')], false),
  ).toBe('on_time');
  expect(deliveryOutcome(base, [proof('a', '2', 'pcs'), proof('b', '0.5', 'kg')], false)).toBe('unknown');
  expect(
    deliveryOutcome(
      base,
      [{ ...proof('a', '2', 'pcs'), productId: 'replaced' }, proof('b', '0.5', 'l')],
      false,
    ),
  ).toBe('unknown');
});
it('distinguishes known late or undispatched orders from missing confirmation', () => {
  expect(deliveryOutcome(base, [], true)).toBe('missed');
  expect(
    deliveryOutcome(
      { ...base, agreedOn: '2026-09-09' },
      [proof('a', '2', 'pcs'), proof('b', '0.5', 'l')],
      false,
    ),
  ).toBe('unknown');
  expect(
    deliveryOutcome(
      { ...base, agreedOn: '2026-09-06', recordedAt: date('2026-09-10') },
      [proof('a', '2', 'pcs', '2026-09-05'), proof('b', '0.5', 'l', '2026-09-05')],
      false,
    ),
  ).toBe('unknown');
  expect(deliveryOutcome(base, [], false)).toBe('unknown');
  expect(deliveryOutcome(base, [proof('a', '1', 'pcs')], false)).toBe('unknown');
  expect(deliveryOutcome(base, [proof('a', '1', 'pcs', '2026-09-10')], false)).toBe('missed');
  expect(deliveryOutcome(base, [proof('a', '3', 'pcs')], false)).toBe('unknown');
});
it('includes unknowns in the denominator and reports a range at partial coverage', () => {
  expect(deliveryIndicators(['on_time', 'missed', 'unknown', 'unknown'])).toEqual({
    n: 4,
    p: 1,
    f: 1,
    u: 2,
    otifPct: null,
    lowerPct: 25,
    upperPct: 75,
    coveragePct: 50,
  });
  expect(deliveryIndicators([])).toMatchObject({
    n: 0,
    otifPct: null,
    lowerPct: null,
    upperPct: null,
    coveragePct: null,
  });
});
