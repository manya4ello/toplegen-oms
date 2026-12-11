import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import countryCodes from './company-country-codes.json';
import { searchCompanyCities, searchCompanyCountries } from './company-geography';

const directory = resolve(__dirname, '../../public/geography');
const realFetch = global.fetch;
const readRows = (code: string) => JSON.parse(readFileSync(resolve(directory, code + '.json'), 'utf8'));
const load = jest.fn(async (url: string) => {
  const match = /^\/geography\/([A-Z]{2})\.json$/.exec(url);
  if (!match) throw new Error('Unexpected network request: ' + url);
  return { ok: true, json: async () => readRows(match[1]!) } as Response;
});

beforeAll(() => { global.fetch = load as typeof fetch; });
afterAll(() => { global.fetch = realFetch; });
beforeEach(() => { load.mockClear(); });

it('finds countries by localized name, other UI languages and alpha-2, without network calls', () => {
  expect(searchCompanyCountries('', 'ru')).toHaveLength(250);
  expect(searchCompanyCountries('израи', 'en')[0]).toEqual({ code: 'IL', label: 'Israel' });
  expect(searchCompanyCountries('ישראל', 'ru')[0]?.code).toBe('IL');
  expect(searchCompanyCountries('de', 'he')[0]?.code).toBe('DE');
  expect(load).not.toHaveBeenCalled();
});

it('has a shard per selectable territory and substantive worldwide and Israeli coverage', () => {
  const counts = countryCodes.map(code => {
    const rows: [number, string, string?, string?, string?][] = readRows(code);
    const values = rows.map(([, name, , , district]) => district ? name + ' (' + district + ')' : name);
    expect(new Set(values).size).toBe(rows.length);
    return rows.length;
  });
  expect(new Set(countryCodes).size).toBe(countryCodes.length);
  expect(counts.filter(Boolean).length).toBeGreaterThan(240);
  expect(counts.reduce((a, b) => a + b, 0)).toBeGreaterThan(200_000);
  expect(readRows('IL').length).toBeGreaterThan(1_200);
});

it('reuses just the chosen country file for multiple languages and never transmits the query', async () => {
  const [ru, he, en] = await Promise.all([
    searchCompanyCities('il', 'Петах', 'ru'),
    searchCompanyCities('IL', 'תקוה', 'he'),
    searchCompanyCities('IL', 'Petah Tiq', 'en'),
  ]);
  expect(load.mock.calls).toEqual([['/geography/IL.json']]);
  expect(ru[0]).toMatchObject({ value: 'Petah Tikva', label: 'Петах-Тиква' });
  expect(he.map(city => city.id)).toContain(ru[0]?.id);
  expect(en.map(city => city.id)).toContain(ru[0]?.id);
});

it('finds native-script and accented names outside Israel, scopes changes of country', async () => {
  expect((await searchCompanyCities('DE', 'München', 'en'))[0]?.value).toBe('Munich');
  expect((await searchCompanyCities('DE', 'Munchen', 'ru'))[0]?.label).toBe('Мюнхен');
  expect((await searchCompanyCities('JP', '東京', 'en')).some(city => city.value === 'Tokyo')).toBe(true);
  expect(await searchCompanyCities('DE', 'פתח תקווה', 'he')).toEqual([]);
});

it('distinguishes namesakes and limits the size of the results', async () => {
  const matches = await searchCompanyCities('US', 'Springfield', 'en');
  const illinois = matches.find(city => city.value === 'Springfield (Illinois)')!;
  const missouri = matches.find(city => city.value === 'Springfield (Missouri)')!;
  expect(illinois.id).not.toEqual(missouri.id);
  expect((await searchCompanyCities('US', illinois.value, 'ru'))[0]).toMatchObject({
    id: illinois.id, value: illinois.value, label: 'Спрингфилд (Illinois)',
  });
  expect(new Set(matches.map(city => city.id)).size).toBe(matches.length);
  expect(await searchCompanyCities('US', 'a', 'en')).toHaveLength(30);
});

it('skips blank and invalid inputs, honours cancellation and allows retry after failure', async () => {
  expect(await searchCompanyCities('../IL', 'Haifa', 'en')).toEqual([]);
  expect(await searchCompanyCities('GB', ' ', 'en')).toEqual([]);
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(searchCompanyCities('GB', 'London', 'en', cancelled.signal)).rejects.toThrow();
  expect(load).not.toHaveBeenCalled();
  load.mockRejectedValueOnce(new Error('offline'));
  await expect(searchCompanyCities('GB', 'London', 'en')).rejects.toThrow('offline');
  expect((await searchCompanyCities('GB', 'London', 'en'))[0]?.value).toBe('London');
});
