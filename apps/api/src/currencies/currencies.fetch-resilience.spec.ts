import { Test } from '@nestjs/testing';
import { CurrenciesService } from './currencies.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { ExchangeRateRecord } from './currencies.types';

// Risk: a rate source that is down, answers with an error, or answers in an
// unexpected format must not break the system and must not wipe or overwrite
// the rates we already hold.

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};

function rate(overrides: Partial<ExchangeRateRecord>): ExchangeRateRecord {
  return {
    id: 'seed',
    fromCurrency: 'USD',
    toCurrency: 'ILS',
    rate: '3.700000',
    rateDate: '2026-01-01',
    source: 'bank_of_israel',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function reply(body: {
  ok?: boolean;
  status?: number;
  json?: unknown;
  text?: string;
  jsonThrows?: boolean;
}) {
  return {
    ok: body.ok ?? true,
    status: body.status ?? 200,
    json: async () => {
      if (body.jsonThrows) throw new SyntaxError('Unexpected token < in JSON');
      return body.json;
    },
    text: async () => body.text ?? '',
  } as unknown as Response;
}

describe('CurrenciesService rate source failures', () => {
  let service: CurrenciesService;
  let fetchMock: jest.SpyInstance;
  let persistSpy: jest.SpyInstance;
  let seeded: ExchangeRateRecord[];

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        CurrenciesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: { recordEvent: jest.fn() } },
        {
          provide: TenantContextService,
          useValue: { getTenantId: () => 'default' },
        },
      ],
    }).compile();
    service = module.get(CurrenciesService);
    await service.onModuleInit();

    seeded = [
      rate({ id: 'usd', fromCurrency: 'USD', rate: '3.700000' }),
      rate({ id: 'eur', fromCurrency: 'EUR', rate: '4.000000' }),
    ];
    (service as any).rates = seeded.map((r) => ({ ...r }));
    persistSpy = jest.spyOn(service as any, 'persistRate');
    fetchMock = jest.spyOn(global, 'fetch');
    jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
    jest
      .spyOn((service as any).logger, 'log')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const ratesNow = () => (service as any).rates as ExchangeRateRecord[];
  const expectPreviousRatesKept = () => {
    expect(ratesNow()).toEqual(seeded);
    expect(persistSpy).not.toHaveBeenCalled();
  };

  describe('Bank of Israel', () => {
    it('keeps previous rates when the network call fails', async () => {
      fetchMock.mockRejectedValue(new Error('ECONNRESET'));
      const res = await service.fetchBankOfIsrael();
      expect(res.persisted).toBe(0);
      expect(res.warnings.join(' ')).toContain('unavailable');
      expectPreviousRatesKept();
    });

    it('ignores the body of a non-2xx response', async () => {
      fetchMock.mockResolvedValue(
        reply({
          ok: false,
          status: 503,
          json: { exchangeRates: [{ key: 'USD', currentExchangeRate: 99 }] },
        }),
      );
      const res = await service.fetchBankOfIsrael();
      expect(res.persisted).toBe(0);
      expect(res.warnings.join(' ')).toContain('503');
      expectPreviousRatesKept();
    });

    it('survives a non-JSON body', async () => {
      fetchMock.mockResolvedValue(reply({ jsonThrows: true }));
      const res = await service.fetchBankOfIsrael();
      expect(res.persisted).toBe(0);
      expect(res.warnings).not.toHaveLength(0);
      expectPreviousRatesKept();
    });

    it.each([
      ['an empty object', {}],
      ['a bare array', [{ key: 'USD', currentExchangeRate: 3.5 }]],
      ['null', null],
      [
        'a renamed list field',
        { rates: [{ key: 'USD', currentExchangeRate: 3.5 }] },
      ],
    ])('keeps previous rates when the payload is %s', async (_name, json) => {
      fetchMock.mockResolvedValue(reply({ json }));
      const res = await service.fetchBankOfIsrael();
      expect(res.persisted).toBe(0);
      expect(res.warnings).not.toHaveLength(0);
      expectPreviousRatesKept();
    });

    it('skips rows with non-numeric rates but still stores the valid rows', async () => {
      fetchMock.mockResolvedValue(
        reply({
          json: {
            exchangeRates: [
              { key: 'USD', currentExchangeRate: '3.5' },
              { key: 'GBP', currentExchangeRate: Number.NaN },
              { key: 'EUR', currentExchangeRate: 4.2 },
            ],
          },
        }),
      );
      const res = await service.fetchBankOfIsrael();
      expect(res.persisted).toBe(1);
      expect(res.warnings).toEqual(
        expect.arrayContaining([
          'USD: invalid rate value',
          'GBP: invalid rate value',
        ]),
      );
      const byPair = Object.fromEntries(
        ratesNow().map((r) => [`${r.fromCurrency}:${r.source}`, r.rate]),
      );
      expect(byPair['USD:bank_of_israel']).toBe('3.700000'); // old USD rate not replaced by the junk row
      expect(byPair['EUR:bank_of_israel_observed']).toBe('4.200000');
    });
  });

  it('stores a dated bank publication on its published day and rejects malformed and future dates', async () => {
    fetchMock.mockResolvedValue(
      reply({
        json: {
          exchangeRates: [
            {
              key: 'JPY',
              currentExchangeRate: 2.4,
              unit: 100,
              lastUpdate: '2020-01-02T15:30:00Z',
            },
            {
              key: 'USD',
              currentExchangeRate: 4,
              lastUpdate: '2099-01-01T12:00:00Z',
            },
            { key: 'EUR', currentExchangeRate: 4, lastUpdate: '2020-02-31' },
          ],
        },
      }),
    );
    const result = await service.fetchBankOfIsrael();
    expect(result.persisted).toBe(1);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        'USD: invalid or future publication date',
        'EUR: invalid or future publication date',
      ]),
    );
    expect(ratesNow()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromCurrency: 'JPY',
          rate: '0.024000',
          rateDate: '2020-01-02',
          source: 'bank_of_israel_published',
        }),
      ]),
    );
  });

  describe('open.er-api', () => {
    it('keeps previous rates when the network call fails', async () => {
      fetchMock.mockRejectedValue(new Error('timeout'));
      await expect(service.fetchOpenExchangeRates()).resolves.toBeUndefined();
      expectPreviousRatesKept();
    });

    it('ignores the body of a non-2xx response', async () => {
      fetchMock.mockResolvedValue(
        reply({
          ok: false,
          status: 500,
          json: { result: 'success', rates: { EUR: 0.9 } },
        }),
      );
      await expect(service.fetchOpenExchangeRates()).resolves.toBeUndefined();
      expectPreviousRatesKept();
    });

    it.each([
      [
        'an error result that still carries rates',
        { result: 'error', rates: { EUR: 0.9 } },
      ],
      ['a missing rates map', { result: 'success' }],
    ])('keeps previous rates on %s', async (_name, json) => {
      fetchMock.mockResolvedValue(reply({ json }));
      await expect(service.fetchOpenExchangeRates()).resolves.toBeUndefined();
      expectPreviousRatesKept();
    });

    it('survives a non-JSON body', async () => {
      fetchMock.mockResolvedValue(reply({ jsonThrows: true }));
      await expect(service.fetchOpenExchangeRates()).resolves.toBeUndefined();
      expectPreviousRatesKept();
    });

    it('skips zero and negative rates', async () => {
      // A valid rate after the bad ones must still be stored: the earlier payload had no valid
      // currency at all, so aborting the whole batch on the first bad rate also passed.
      fetchMock.mockResolvedValue(
        reply({
          json: {
            result: 'success',
            base_code: 'USD',
            time_last_update_unix: 1577836800,
            rates: {
              USD: 1,
              ILS: 3.7,
              GBP: 0,
              JPY: -5,
              CAD: 'n/a',
              AUD: Infinity,
              CHF: 0.9,
            },
          },
        }),
      );
      await service.fetchOpenExchangeRates();
      expect(
        ratesNow()
          .filter((r) => r.source === 'open_exchange_rates_published')
          .map((r) => [r.fromCurrency, r.rate, r.rateDate]),
      ).toEqual([
        ['USD', '3.700000', '2020-01-01'],
        ['CHF', '4.111111', '2020-01-01'],
      ]);
    });
  });

  describe('Central Bank of Russia', () => {
    it('keeps previous rates when the network call fails', async () => {
      fetchMock.mockRejectedValue(new Error('ENOTFOUND'));
      const res = await service.fetchCentralBankRussia();
      expect(res.persisted).toBe(0);
      expectPreviousRatesKept();
    });

    it('ignores the body of a non-2xx response', async () => {
      fetchMock.mockResolvedValue(
        reply({
          ok: false,
          status: 502,
          text: '<Valute><CharCode>USD</CharCode><Nominal>1</Nominal><Value>90,5</Value></Valute>',
        }),
      );
      const res = await service.fetchCentralBankRussia();
      expect(res.persisted).toBe(0);
      expect(res.warnings.join(' ')).toContain('502');
      expectPreviousRatesKept();
    });

    it('keeps previous rates when the answer is an HTML page instead of XML rates', async () => {
      fetchMock.mockResolvedValue(
        reply({
          text: '<html><body>Service temporarily unavailable</body></html>',
        }),
      );
      const res = await service.fetchCentralBankRussia();
      expect(res.persisted).toBe(0);
      expect(res.warnings.join(' ')).toContain('no Valute');
      expectPreviousRatesKept();
    });

    it('skips entries with zero or malformed values but stores the valid ones', async () => {
      const valute = (code: string, nominal: string, value: string) =>
        `<Valute><CharCode>${code}</CharCode><Nominal>${nominal}</Nominal><Value>${value}</Value></Valute>`;
      fetchMock.mockResolvedValue(
        reply({
          text:
            valute('USD', '1', '0') +
            valute('EUR', '0', '99,1') +
            valute('JPY', '100', '60,5'),
        }),
      );
      const res = await service.fetchCentralBankRussia();
      expect(res.persisted).toBe(1);
      const stored = ratesNow().filter((r) => r.source === 'central_bank_rf');
      expect(stored.map((r) => [r.fromCurrency, r.toCurrency, r.rate])).toEqual(
        [['JPY', 'RUB', '0.605000']],
      );
    });
  });

  describe('scheduledFetch', () => {
    it('does not throw and keeps previous rates when every source is down', async () => {
      fetchMock.mockRejectedValue(new Error('network down'));
      await expect(service.scheduledFetch()).resolves.toBeUndefined();
      expectPreviousRatesKept();
    });

    it('still queries the aggregator when a national bank fetch blows up', async () => {
      jest
        .spyOn(service, 'fetchBankOfIsrael')
        .mockRejectedValue(new Error('boom'));
      const aggregator = jest
        .spyOn(service, 'fetchOpenExchangeRates')
        .mockResolvedValue(undefined);
      await expect(service.scheduledFetch()).resolves.toBeUndefined();
      expect(aggregator).toHaveBeenCalledTimes(1);
    });
  });
});
