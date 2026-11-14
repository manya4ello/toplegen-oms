import { Test, TestingModule } from '@nestjs/testing';
import { CurrenciesService } from './currencies.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { ExchangeRateRecord } from './currencies.types';

const mockTenantContext = { getTenantId: () => 'default' };

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};

const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };

function makeRate(overrides: Partial<ExchangeRateRecord> = {}): ExchangeRateRecord {
  return {
    id: Math.random().toString(36).slice(2),
    fromCurrency: 'USD',
    toCurrency: 'ILS',
    rate: '3.68',
    rateDate: '2026-01-01',
    source: 'manual',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('CurrenciesService', () => {
  let service: CurrenciesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrisma.connectIfConfigured.mockResolvedValue(false);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CurrenciesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: TenantContextService, useValue: mockTenantContext },
      ],
    }).compile();

    service = module.get<CurrenciesService>(CurrenciesService);
    await service.onModuleInit();
  });

  // ── getLatestRates ──────────────────────────────────────────────────────────
  it('reads current TX rates with native freshest/source/date semantics while leaving the ordinary cache intact', async () => {
    (service as any).rates = [makeRate({ fromCurrency: 'USD', rate: '1' }), makeRate({ fromCurrency: 'EUR', rate: '1' })];
    const rows = [
      makeRate({ rate: '3', source: 'manual', rateDate: '2026-01-01' }),
      makeRate({ rate: '4', source: 'bank_of_israel', rateDate: '2026-02-01' }),
      makeRate({ rate: '5', source: 'manual', rateDate: '2026-02-01' }),
      makeRate({ fromCurrency: 'EUR', rate: '2', rateDate: '2026-02-01' }),
    ].map(row => ({ ...row, rateDate: new Date(row.rateDate), createdAt: new Date(row.createdAt) }));
    const tx: any = { exchangeRate: { findMany: jest.fn(async () => rows) } };
    await expect(service.convertCross(10, 'USD', 'EUR', tx)).resolves.toBe(25);
    await expect(service.getRateForDate('USD', 'ILS', '2026-01-31', tx)).resolves.toBe('3');
    await expect(service.getRateForDate('USD', 'ILS', '2026-02-01', tx)).resolves.toBe('5');
    await expect(service.getCrossRate('USD', 'EUR')).resolves.toBe(1);
    expect(tx.exchangeRate.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: { in: ['default', 'default'] } } }));
    tx.exchangeRate.findMany.mockRejectedValue(new Error('TX unavailable'));
    await expect(service.getCrossRate('USD', 'EUR', tx)).rejects.toThrow('TX unavailable');
  });

  describe('getLatestRates', () => {
    it('returns baseCurrency ILS and availableCurrencies list', async () => {
      const workspace = await service.getLatestRates();
      expect(workspace.baseCurrency).toBe('ILS');
      expect(workspace.availableCurrencies).toContain('USD');
      expect(workspace.availableCurrencies).toContain('EUR');
    });

    it('returns empty latestRates when no rates loaded', async () => {
      const workspace = await service.getLatestRates();
      expect(workspace.latestRates).toHaveLength(0);
    });

    it('returns the latest rate record for each currency pair', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', rateDate: '2026-01-01', rate: '3.60' }),
        makeRate({ fromCurrency: 'USD', rateDate: '2026-01-05', rate: '3.70' }),
      ];
      const workspace = await service.getLatestRates();
      const usdRate = workspace.latestRates.find((r) => r.fromCurrency === 'USD');
      expect(usdRate?.rate).toBe('3.70');
    });

    it('returns separate records for different currency pairs', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.68' }),
        makeRate({ fromCurrency: 'EUR', toCurrency: 'ILS', rate: '3.95' }),
      ];
      const workspace = await service.getLatestRates();
      expect(workspace.latestRates).toHaveLength(2);
    });
  });

  // ── convertToIls ────────────────────────────────────────────────────────────

  describe('convertToIls', () => {
    it('returns same amount for ILS (base currency) without conversion', async () => {
      const result = await service.convertToIls(100, 'ILS');
      expect(result).toBe(100);
    });

    it('converts USD to ILS using loaded rate', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.68', source: 'manual' }),
      ];
      const result = await service.convertToIls(10, 'USD');
      expect(result).toBe(36.80);
    });

    it('returns null when no rate exists for currency (BUG-154: no silent 1:1)', async () => {
      (service as any)['rates'] = [];
      const result = await service.convertToIls(50, 'EUR');
      expect(result).toBeNull();
    });

    it('a fresh bank rate beats a stale manual override (BUG-154 freshness)', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.20', source: 'manual', rateDate: '2026-01-01' }),
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.70', source: 'bank_of_israel', rateDate: '2026-06-01' }),
      ];
      // newer date wins regardless of source priority
      const result = await service.convertToIls(1, 'USD');
      expect(result).toBe(3.7);
    });

    it('prefers a manual rate over bank_of_israel on the same date (higher SOURCE_PRIORITY)', async () => {
      // SOURCE_PRIORITY: open_exchange_rates=1, bank_of_israel=2, central_bank_local=3, manual=4
      // Higher number = higher priority, so manual beats BOI in the sort (pb - pa order means higher wins)
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.50', source: 'bank_of_israel', rateDate: '2026-01-01' }),
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.99', source: 'manual', rateDate: '2026-01-01' }),
      ];
      // manual has priority 4 > bank_of_israel priority 2, so manual is "best"
      const result = await service.convertToIls(1, 'USD');
      expect(result).toBe(3.99);
    });

    it('prefers newest rate when source priority is equal', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.60', source: 'manual', rateDate: '2026-01-01' }),
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.80', source: 'manual', rateDate: '2026-01-10' }),
      ];
      const result = await service.convertToIls(1, 'USD');
      expect(result).toBe(3.80);
    });
  });

  // ── convertCross ────────────────────────────────────────────────────────────

  describe('convertCross', () => {
    it('returns same amount for identity (from === to)', async () => {
      const result = await service.convertCross(100.123456, 'USD', 'USD');
      expect(result).toBe(100.123456);
    });

    it('converts X→ILS using best X→ILS rate', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.70' }),
      ];
      const result = await service.convertCross(10, 'USD', 'ILS');
      expect(result).toBe(37.0);
    });

    it('converts ILS→X via inverse of X→ILS', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'EUR', toCurrency: 'ILS', rate: '4.00' }),
      ];
      const result = await service.convertCross(40, 'ILS', 'EUR');
      expect(result).toBe(10.0);
    });

    it('cross-converts USD→EUR via the ILS pivot', async () => {
      // 1 USD = 3.70 ILS, 1 EUR = 4.00 ILS → 1 USD = 0.925 EUR
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.70' }),
        makeRate({ fromCurrency: 'EUR', toCurrency: 'ILS', rate: '4.00' }),
      ];
      const result = await service.convertCross(100, 'USD', 'EUR');
      expect(result).toBeCloseTo(92.5, 2);
    });

    it('exposes the unrounded cross-rate for bounded batch conversion', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'EUR', toCurrency: 'ILS', rate: '4.00' }),
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.70' }),
      ];

      const rate = await service.getCrossRate('EUR', 'USD');

      expect(rate).toBeCloseTo(4 / 3.7, 10);
      expect(await service.convertCross(100, 'EUR', 'USD')).toBeCloseTo(
        108.11,
        2,
      );
    });

    it('returns null when the source rate is missing', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.70' }),
      ];
      const result = await service.convertCross(100, 'JPY', 'USD');
      expect(result).toBeNull();
    });

    it('returns null when the target rate is missing', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.70' }),
      ];
      const result = await service.convertCross(100, 'USD', 'JPY');
      expect(result).toBeNull();
    });
  });

  // ── getRateForDate ──────────────────────────────────────────────────────────

  describe('getRateForDate', () => {
    it('returns rate for exact matching date', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.68', rateDate: '2026-01-05' }),
      ];
      const rate = await service.getRateForDate('USD', 'ILS', '2026-01-05');
      expect(rate).toBe('3.68');
    });

    it('returns the most recent rate on or before the requested date', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.50', rateDate: '2026-01-01' }),
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.68', rateDate: '2026-01-03' }),
      ];
      // Requesting rate for 2026-01-04 — should get 2026-01-03 (latest on or before)
      const rate = await service.getRateForDate('USD', 'ILS', '2026-01-04');
      expect(rate).toBe('3.68');
    });

    it('returns null when no rate exists on or before the given date', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.68', rateDate: '2026-02-01' }),
      ];
      const rate = await service.getRateForDate('USD', 'ILS', '2026-01-01');
      expect(rate).toBeNull();
    });

    it('returns null when no rates exist at all', async () => {
      (service as any)['rates'] = [];
      const rate = await service.getRateForDate('USD', 'ILS', '2026-01-10');
      expect(rate).toBeNull();
    });

    it('returns null for unknown currency pair', async () => {
      (service as any)['rates'] = [
        makeRate({ fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.68', rateDate: '2026-01-01' }),
      ];
      const rate = await service.getRateForDate('GBP', 'ILS', '2026-01-01');
      expect(rate).toBeNull();
    });
  });

  // ── setManualRate ───────────────────────────────────────────────────────────

  describe('setManualRate', () => {
    const mockActor = { id: 'user-1', login: 'admin', displayName: 'Admin', tenantId: 'default' };

    it('adds the new rate to in-memory rates (connectionEnabled=false)', async () => {
      const before = (service as any)['rates'] as ExchangeRateRecord[];
      const countBefore = before.length;

      await service.setManualRate(
        { fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.75', rateDate: '2026-01-15' },
        mockActor as never,
      );

      const after = (service as any)['rates'] as ExchangeRateRecord[];
      expect(after.length).toBe(countBefore + 1);
      const added = after.find((r) => r.rate === '3.75');
      expect(added).toBeDefined();
      expect(added?.source).toBe('manual');
    });

    it('records an audit event on manual rate set', async () => {
      await service.setManualRate(
        { fromCurrency: 'EUR', toCurrency: 'ILS', rate: '3.95', rateDate: '2026-01-15' },
        mockActor as never,
      );
      expect(mockAudit.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'currency.rate_set_manual' }),
      );
    });

    it('normalises currency codes to uppercase', async () => {
      await service.setManualRate(
        { fromCurrency: 'eur', toCurrency: 'ils', rate: '3.90', rateDate: '2026-01-15' },
        mockActor as never,
      );
      const rates = (service as any)['rates'] as ExchangeRateRecord[];
      const added = rates.find((r) => r.rate === '3.90');
      expect(added?.fromCurrency).toBe('EUR');
      expect(added?.toCurrency).toBe('ILS');
    });

    it('returns workspace with baseCurrency ILS after setting rate', async () => {
      const workspace = await service.setManualRate(
        { fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.72', rateDate: '2026-01-16' },
        mockActor as never,
      );
      expect(workspace.baseCurrency).toBe('ILS');
    });

    // BUG-154: the upsert must be keyed by the tenant-scoped unique key so one
    // tenant's manual override can never overwrite another tenant's row.
    it('upserts a manual rate under the acting tenant in the tenant-scoped key', async () => {
      const upsert = jest.fn().mockResolvedValue({
        id: 'r1', fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.81',
        rateDate: new Date('2026-02-01T00:00:00.000Z'), source: 'manual', createdAt: new Date(),
      });
      const dbPrisma = {
        connectionEnabled: true,
        connectIfConfigured: jest.fn().mockResolvedValue(true),
        exchangeRate: { upsert, count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) },
      };
      const dbModule = await Test.createTestingModule({
        providers: [
          CurrenciesService,
          { provide: PrismaService, useValue: dbPrisma },
          { provide: AuditService, useValue: mockAudit },
          { provide: TenantContextService, useValue: { getTenantId: () => 'tenant-x' } },
        ],
      }).compile();
      const dbService = dbModule.get<CurrenciesService>(CurrenciesService);

      await dbService.setManualRate(
        { fromCurrency: 'USD', toCurrency: 'ILS', rate: '3.81', rateDate: '2026-02-01' },
        { id: 'u', login: 'a', displayName: 'A', tenantId: 'tenant-x' } as never,
      );

      expect(upsert).toHaveBeenCalledTimes(1);
      const arg = upsert.mock.calls[0][0];
      expect(arg.where.tenantId_fromCurrency_toCurrency_rateDate_source.tenantId).toBe('tenant-x');
      expect(arg.create.tenantId).toBe('tenant-x');
    });
  });

  describe('choosing a rate does not depend on the order rows are stored in', () => {
    const fresh = () => makeRate({ rate: '3.70', source: 'bank_of_israel', rateDate: '2026-06-01' });
    const stale = () => makeRate({ rate: '3.20', source: 'manual', rateDate: '2026-01-01' });

    it.each([
      ['fresh first', () => [fresh(), stale()]],
      ['stale first', () => [stale(), fresh()]],
    ])('the freshest date wins (%s)', async (_order, rows) => {
      (service as any)['rates'] = rows();
      await expect(service.convertToIls(1, 'USD')).resolves.toBe(3.7);
    });

    it.each([
      ['manual first', ['manual', 'bank_of_israel']],
      ['bank first', ['bank_of_israel', 'manual']],
    ])('on the same date the manual rate wins (%s)', async (_order, sources) => {
      (service as any)['rates'] = sources.map((source) =>
        makeRate({ source: source as ExchangeRateRecord['source'], rate: source === 'manual' ? '3.99' : '3.50' }),
      );
      await expect(service.convertToIls(1, 'USD')).resolves.toBe(3.99);
    });

    it('the workspace keeps the newest record when an older one is stored after it', async () => {
      (service as any)['rates'] = [
        makeRate({ rate: '3.70', rateDate: '2026-01-05' }),
        makeRate({ rate: '3.60', rateDate: '2026-01-01' }),
      ];
      const workspace = await service.getLatestRates();
      expect(workspace.latestRates.map((r) => r.rate)).toEqual(['3.70']);
    });
  });

  describe('cross rates', () => {
    it('a currency against itself is 1 even with no rates on record', async () => {
      (service as any)['rates'] = [];
      await expect(service.getCrossRate('USD', 'USD')).resolves.toBe(1);
    });

    it('stays unknown, not zero, when either side has no rate', async () => {
      (service as any)['rates'] = [makeRate({ fromCurrency: 'USD', rate: '3.70' })];
      await expect(service.getCrossRate('USD', 'EUR')).resolves.toBeNull();
      await expect(service.getCrossRate('EUR', 'USD')).resolves.toBeNull();
    });

    it("does not use another currency's rate", async () => {
      (service as any)['rates'] = [makeRate({ fromCurrency: 'EUR', rate: '4.00' })];
      await expect(service.convertToIls(1, 'USD')).resolves.toBeNull();
    });
  });
});
