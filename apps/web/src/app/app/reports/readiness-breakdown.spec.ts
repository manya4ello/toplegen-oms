import {
  readinessBreakdown,
  type ReadinessBreakdownInput,
} from './readiness-breakdown';

const section = (
  code: string,
  state: ReadinessBreakdownInput['state'],
  stale = false,
): ReadinessBreakdownInput => ({ code, label: code, state, stale });

describe('picture readiness breakdown (BUG-190 follow-up)', () => {
  it('counts every section that is not unavailable', () => {
    // The server's rule, mirrored: partial still counts, unavailable does not.
    const breakdown = readinessBreakdown([
      section('a', 'available'),
      section('b', 'partial'),
      section('c', 'unavailable'),
    ]);

    expect(breakdown.counted).toBe(2);
    expect(breakdown.total).toBe(3);
    expect(breakdown.rows.map((r) => r.counted)).toEqual([true, true, false]);
  });

  it('reproduces the 7 of 9 the card prints', () => {
    // This is the reconciliation the reader could not do: two unavailable
    // sections out of nine give 78%, and no amount of staleness changes it.
    const sections = [
      section('workingCapital', 'available'),
      section('unshippedPortfolio', 'available', true),
      section('overduePortfolio', 'partial'),
      section('openWork', 'available', true),
      section('inbox', 'available'),
      section('control', 'partial'),
      section('liquidity', 'unavailable'),
      section('margin', 'unavailable'),
      section('interventions', 'available'),
    ];
    const breakdown = readinessBreakdown(sections);

    expect(breakdown.counted).toBe(7);
    expect(breakdown.total).toBe(9);
    expect(Math.round((breakdown.counted / breakdown.total) * 100)).toBe(78);
  });

  it('says a stale section still counted, so the list reconciles with the number', () => {
    // The old attention list showed stale sections beside unavailable ones and
    // explained neither, so counting its entries gave the wrong answer.
    const breakdown = readinessBreakdown([
      section('fresh', 'available'),
      section('staleButFine', 'available', true),
      section('gone', 'unavailable'),
    ]);

    expect(breakdown.rows.map((r) => r.note)).toEqual([
      null,
      'stale_but_counted',
      'not_counted',
    ]);
  });

  it('marks an unavailable section as not counted even when it is not stale', () => {
    const [row] = readinessBreakdown([section('gone', 'unavailable')]).rows;
    expect(row).toMatchObject({ counted: false, note: 'not_counted' });
  });

  it('handles an empty section list without dividing by zero downstream', () => {
    expect(readinessBreakdown([])).toEqual({ rows: [], counted: 0, total: 0 });
  });
});
