import { dict, LOCALES } from '@/lib/i18n';
import type { ContractItem } from '@/lib/domain';
import {
  contractCreatedByText,
  contractExpiredMarker,
  contractKindLabel,
  contractStatusLabel,
  contractStatusVariant,
  contractValidityRangeText,
  contractVoidedByText,
  formatContractCeiling,
  formatContractDate,
} from './contract-presentation';

const statuses = ['draft', 'active', 'closed', 'voided'] as const;
const kinds = ['sales', 'purchase'] as const;

describe('contract labels', () => {
  it.each(LOCALES)('%s: each status and each kind has its own readable label, never the raw code', (locale) => {
    const copy = dict[locale].pages.contracts;
    const statusLabels = statuses.map((status) => contractStatusLabel(status, copy));
    const kindLabels = kinds.map((kind) => contractKindLabel(kind, copy));

    expect(new Set(statusLabels).size).toBe(statuses.length);
    expect(new Set(kindLabels).size).toBe(kinds.length);
    expect([...statusLabels, ...kindLabels].filter((label) => !label.trim() || [...statuses, ...kinds].some((code) => label === code))).toEqual([]);
  });

  it('gives a voided contract the danger tone and an active one the success tone; draft and closed stay neutral', () => {
    // StatusBadge's own auto-detection has no entry for `closed` or `voided`, so without
    // this override a voided contract would read like a routine draft.
    expect(statuses.map(contractStatusVariant)).toEqual(['neutral', 'success', 'neutral', 'danger']);
  });

  it.each(LOCALES)('%s: the expired marker appears only when the server says the contract is expired', (locale) => {
    const copy = dict[locale].pages.contracts;

    expect(contractExpiredMarker(true, copy)?.trim()).toBeTruthy();
    expect(contractExpiredMarker(false, copy)).toBeNull();
  });
});

describe('contract dates', () => {
  // A reader west of Greenwich: any formatter that falls back to the reader's own zone shows the day before.
  const RealDateTimeFormat = Intl.DateTimeFormat;
  beforeEach(() => {
    jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(((locale?: string, options?: Intl.DateTimeFormatOptions) => new RealDateTimeFormat(locale, { timeZone: 'America/Los_Angeles', ...options })) as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('shows an em dash for a missing date, not "Invalid Date"', () => {
    expect(formatContractDate(null, 'en')).toBe('—');
  });

  it.each([
    ['en', /^11 Sep/],
    ['ru', /^11 сент/],
    ['he', /^11 בספט/],
  ] as const)('%s: a calendar day stored as midnight UTC reads as the 11th, even west of Greenwich', (locale, expected) => {
    expect(formatContractDate('2026-09-11T00:00:00.000Z', locale)).toMatch(expected);
  });

  it.each([
    ['both ends', '2026-01-01', '2026-12-31', `${formatContractDate('2026-01-01', 'en')} – ${formatContractDate('2026-12-31', 'en')}`],
    ['only the start', '2026-01-01', null, `${formatContractDate('2026-01-01', 'en')} –`],
    ['only the end', null, '2026-12-31', `– ${formatContractDate('2026-12-31', 'en')}`],
    ['neither end', null, null, '—'],
  ] as const)('validity with %s', (_name, from, until, expected) => {
    expect(contractValidityRangeText(from, until, 'en')).toBe(expected);
  });
});

describe('contract ceiling', () => {
  it('shows the amount together with its currency code', () => {
    expect(formatContractCeiling('10000000', 'EUR', 'en')).toMatch(/EUR\s?10,000,000\.00/);
  });

  it.each([
    [null, 'EUR'],
    ['10000000', null],
    [null, null],
  ] as const)('shows an em dash when the amount/currency pair is incomplete (%j, %j)', (amount, currency) => {
    expect(formatContractCeiling(amount, currency, 'en')).toBe('—');
  });

  it.each([
    ['100', 'EURO', 'EURO 100.00'],
    ['not-a-number', 'EUR', 'EUR not-a-number'],
  ])('keeps the raw values instead of throwing for amount %j in currency %j', (amount, currency, expected) => {
    expect(formatContractCeiling(amount, currency, 'en')).toBe(expected);
  });
});

describe('who created and who voided a contract', () => {
  const contract = {
    createdByName: 'Dana Cohen',
    createdAt: '2026-09-11T08:00:00.000Z',
    voidedByName: 'Amit Levi',
    voidedAt: '2026-09-12T09:30:00.000Z',
  } as ContractItem;

  it.each([
    ['creator and date', contractCreatedByText(contract, 'en'), `Dana Cohen · ${formatContractDate(contract.createdAt, 'en')}`],
    ['voider and date', contractVoidedByText(contract, 'en'), `Amit Levi · ${formatContractDate(contract.voidedAt, 'en')}`],
    ['voider alone when the void time is missing', contractVoidedByText({ ...contract, voidedAt: null }, 'en'), 'Amit Levi'],
    ['an em dash when the voider is unknown', contractVoidedByText({ ...contract, voidedByName: null, voidedAt: null }, 'en'), '—'],
  ])('shows %s', (_name, actual, expected) => {
    expect(actual).toBe(expected);
  });
});
