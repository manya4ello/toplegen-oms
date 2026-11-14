import { findSuppliersNamedInText } from './supplier-suggestions';

const PELTON = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  displayName: 'Pelton',
  aliases: [] as string[],
};
const TELLMARK = {
  id: 'aaaaaaaa-0000-4000-8000-000000000002',
  displayName: 'Tellmark Ltd',
  aliases: ['TELLMARK'],
};

describe('findSuppliersNamedInText (FEAT-139)', () => {
  it('finds the supplier RFQ-2026-0010 names in its covering note', () => {
    const note =
      'Email 04.09.2026 from supply@belmont.example — Maria Logistics asked if Pelton requests are allowed; 8 Pelton cutter positions × 2.';

    expect(findSuppliersNamedInText(note, [PELTON, TELLMARK])).toEqual([
      {
        supplierCompanyId: PELTON.id,
        supplierCompanyName: 'Pelton',
        matchedTerm: 'Pelton',
      },
    ]);
  });

  it('matches regardless of case and around punctuation', () => {
    for (const text of ['PELTON cutters', 'pelton, 8 pcs', 'Pelton-cutter']) {
      expect(findSuppliersNamedInText(text, [PELTON])).toHaveLength(1);
    }
  });

  it('does not match a name buried inside a part code', () => {
    // The whole point of tokenizing: SCRT006006CVM is not a mention of anyone.
    const acme = { id: 'x', displayName: 'RT0', aliases: [] };
    expect(findSuppliersNamedInText('SCRT006006CVM 2 pcs', [acme])).toEqual([]);
  });

  it('requires every word of a multi-word name to be present', () => {
    const precision = {
      id: 'y',
      displayName: 'Pelton Precision Tools',
      aliases: [],
    };
    expect(findSuppliersNamedInText('Pelton cutters', [precision])).toEqual([]);
    expect(
      findSuppliersNamedInText('Pelton Precision Tools order', [precision]),
    ).toHaveLength(1);
  });

  it('reports the fullest matching term as the evidence', () => {
    const supplier = {
      id: 'z',
      displayName: 'Pelton',
      aliases: ['Pelton Precision'],
    };
    expect(
      findSuppliersNamedInText('order from Pelton Precision', [supplier])[0]
        ?.matchedTerm,
    ).toBe('Pelton Precision');
  });

  it('matches an alias the tenant recorded, not just the display name', () => {
    expect(findSuppliersNamedInText('need TELLMARK inserts', [TELLMARK])[0]).toEqual({
      supplierCompanyId: TELLMARK.id,
      supplierCompanyName: 'Tellmark Ltd',
      matchedTerm: 'TELLMARK',
    });
  });

  it('ignores terms too short to be evidence', () => {
    const shortName = { id: 'q', displayName: 'AB', aliases: ['A'] };
    expect(findSuppliersNamedInText('AB tooling for A', [shortName])).toEqual(
      [],
    );
  });

  it('returns nothing for empty or wordless text', () => {
    expect(findSuppliersNamedInText('', [PELTON])).toEqual([]);
    expect(findSuppliersNamedInText('   —  ...', [PELTON])).toEqual([]);
  });

  it('orders matches by supplier name so the list is stable', () => {
    const text = 'Pelton and TELLMARK both quote this';
    expect(
      findSuppliersNamedInText(text, [PELTON, TELLMARK]).map(
        (match) => match.supplierCompanyName,
      ),
    ).toEqual(['Tellmark Ltd', 'Pelton']);
  });
});
