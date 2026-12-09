import { randomUUID } from 'node:crypto';
import type { Response as HttpResponse } from 'express';
import { Workbook } from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CurrenciesController } from '../currencies/currencies.controller';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { DirectTradeRecordService } from '../procurement/direct-trade-record.service';
import { AuditService } from '../users/audit.service';
import { TradeAnalyticsController } from './trade-analytics.controller';
import { TradeAnalyticsService } from './trade-analytics.service';

const database = process.env.TEST_POSTGRES_URL;
const describePostgres = database ? describe : describe.skip;

describePostgres('native trade analytics FX on PostgreSQL', () => {
  const tenantId = randomUUID();
  const foreignTenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    displayName: 'Synthetic report reader',
    login: 'currency-fixture@example.test',
    roles: ['director'],
    permissions: [
      'sales_order.read',
      'purchase_order.read',
      'purchase_order.write',
      'pricing.cost.read',
      'settings.manage',
    ],
  };
  const context = new TenantContextService();
  function itScoped(name: string, run: () => Promise<void>) {
    it(name, () => context.run(tenantId, run));
  }
  let db: PrismaService;
  let currencies: CurrenciesService;
  let trds: DirectTradeRecordService;
  let reports: TradeAnalyticsController;
  const oldUrl = process.env.DATABASE_URL;
  const oldConnect = process.env.DATABASE_AUTO_CONNECT;

  beforeAll(async () => {
    process.env.DATABASE_URL = database;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = wrapPrismaServiceWithTenantGuard(new PrismaService(context));
    await db.connectIfConfigured();
    await db.tenant.create({
      data: {
        id: tenantId,
        slug: tenantId,
        name: 'Synthetic trade tenant',
        defaultCurrency: 'ILS',
        trialEndsAt: new Date('2030-01-01'),
        isTestTenant: true,
      },
    });
    await db.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    const audit = new AuditService(db, context, { get: () => null } as never);
    currencies = new CurrenciesService(db, audit, context);
    trds = new DirectTradeRecordService(
      db,
      context,
      audit,
      new IdempotencyService(db),
    );
    reports = new TradeAnalyticsController(
      new TradeAnalyticsService(db, context, currencies),
      undefined as never,
      undefined as never,
      undefined as never,
    );
  });

  afterAll(async () => {
    if (db?.connectionEnabled) {
      await db.procDirectTradeRecord.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } });
      await db.authUser.deleteMany({ where: { tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } });
      await db.exchangeRate.deleteMany({
        where: {
          OR: [
            { tenantId: { in: [tenantId, foreignTenantId] } },
            {
              tenantId: 'default',
              source: {
                in: [
                  'bank_of_israel_published',
                  'open_exchange_rates_published',
                ],
              },
              rateDate: {
                in: [
                  new Date('2026-11-27'),
                  new Date('2026-11-30'),
                  new Date('2026-12-02'),
                ],
              },
            },
          ],
        },
      });
      await db.$disconnect();
    }
    if (oldUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldUrl;
    if (oldConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = oldConnect;
  });

  async function ingestBankRates(
    day: string,
    usd: number,
    eur: number,
    publicationDay = day,
  ) {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          exchangeRates: [
            {
              key: 'USD',
              currentExchangeRate: usd,
              unit: 1,
              lastUpdate: publicationDay + 'T12:00:00Z',
            },
            {
              key: 'EUR',
              currentExchangeRate: eur,
              unit: 1,
              lastUpdate: publicationDay + 'T12:00:00Z',
            },
            {
              key: 'JPY',
              currentExchangeRate: 2.4,
              unit: 100,
              lastUpdate: publicationDay + 'T12:00:00Z',
            },
          ],
        }),
      ),
    );
    // Freeze the provider fetch date while keeping the real PostgreSQL driver timers.
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'setInterval',
        'queueMicrotask',
      ],
    });
    jest.setSystemTime(new Date(day + 'T12:00:00Z'));
    try {
      expect(await currencies.fetchBankOfIsrael()).toEqual({
        persisted: 3,
        warnings: [],
      });
    } finally {
      jest.useRealTimers();
      fetch.mockRestore();
    }
  }

  itScoped('uses the same shared native bank entries displayed in Currency Rates on both requested periods', async () => {
    await ingestBankRates('2026-11-29', 3.6, 3.9, '2026-11-27');
    await ingestBankRates('2026-11-30', 3.7, 4);
    // This is the DatabaseModule proxy/extension under a real request tenant context.
    expect(
      await db.exchangeRate.findMany({
        where: { source: 'bank_of_israel_published' },
      }),
    ).toEqual([]);
    expect(db.lastGuardInjection).toEqual({
      model: 'ExchangeRate',
      operation: 'findMany',
      tenantId,
    });
    expect((await currencies.getLatestRates()).latestRates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromCurrency: 'EUR',
          toCurrency: 'ILS',
          rate: '4',
          source: 'bank_of_israel_published',
        }),
        expect.objectContaining({
          fromCurrency: 'JPY',
          toCurrency: 'ILS',
          rate: '0.024',
          source: 'bank_of_israel_published',
        }),
      ]),
    );
    expect(
      await db.exchangeRate.count({
        where: { tenantId, source: 'bank_of_israel_published' },
      }),
    ).toBe(0);

    const trade = await trds.create(
      {
        mode: 'historical_completed',
        supplierCompanyName: 'Synthetic supplier',
        customerCompanyName: 'Synthetic buyer',
        purchaseReference: 'SYNTHETIC-NOV-ORDER',
        purchaseDate: '2026-11-29',
        purchaseCurrencyCode: 'EUR',
        saleDate: '2026-11-30',
        saleCurrencyCode: 'USD',
        saleTotalAmount: 300,
        lines: [
          {
            description: 'Industrial valves',
            quantity: 2,
            uom: 'pcs',
            purchaseUnitPrice: 100,
            saleUnitPrice: 150,
          },
        ],
      },
      actor,
      randomUUID(),
    );
    const week = { from: '2026-11-29', to: '2026-12-05', view: 'facts' };
    const nov = { from: '2026-11-01', to: '2026-11-30', view: 'facts' };
    for (const period of [week, nov]) {
      expect(await reports.purchases(period, actor)).toMatchObject({
        total: 1,
        rows: [
          {
            documentId: trade.id,
            amount: '200',
            baseAmount: '780',
            rate: '3.9',
            rateDate: '2026-11-27',
            rateBasis: 'prior_day',
            rateSource: 'bank_of_israel_published',
          },
        ],
      });
      expect(await reports.sales(period, actor)).toMatchObject({
        total: 1,
        rows: [
          {
            documentId: trade.id,
            amount: '300',
            baseAmount: '1110',
            rate: '3.7',
            rateDate: '2026-11-30',
            rateBasis: 'same_day',
            rateSource: 'bank_of_israel_published',
          },
        ],
      });
    }
  });

  itScoped('uses valid in-scope rates only, preserves zero, distinguishes missing operands and exports the evidence', async () => {
    await ingestBankRates('2026-12-02', 3.8, 4.05);
    await currencies.setManualRate(
      {
        fromCurrency: 'EUR',
        toCurrency: 'ILS',
        rate: '4.2',
        rateDate: '2026-12-02',
      },
      actor,
    );
    await currencies.setManualRate(
      {
        fromCurrency: 'CAD',
        toCurrency: 'ILS',
        rate: '2',
        rateDate: '2026-12-06',
      },
      actor,
    );
    await currencies.setManualRate(
      {
        fromCurrency: 'ILS',
        toCurrency: 'CAD',
        rate: '0.5',
        rateDate: '2026-12-04',
      },
      actor,
    );
    await currencies.setManualRate(
      {
        fromCurrency: 'USD',
        toCurrency: 'ILS',
        rate: '40',
        rateDate: '2026-12-02',
      },
      actor,
    );
    const provider = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          result: 'success',
          base_code: 'USD',
          time_last_update_unix:
            new Date('2026-12-02T10:00:00Z').getTime() / 1000,
          rates: { USD: 1, ILS: 3.6, DKK: 8 },
        }),
      ),
    );
    try {
      await currencies.fetchOpenExchangeRates();
    } finally {
      provider.mockRestore();
    }
    const published = await db.exchangeRate.findMany({
      where: {
        tenantId: 'default',
        source: 'open_exchange_rates_published',
        rateDate: new Date('2026-12-02'),
      },
    });
    expect(published).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fromCurrency: 'USD', toCurrency: 'ILS' }),
        expect.objectContaining({ fromCurrency: 'DKK', toCurrency: 'ILS' }),
      ]),
    );
    expect(
      published.find((row) => row.fromCurrency === 'DKK')?.rate.toFixed(),
    ).toBe('0.45');
    expect(
      await new CurrenciesController(currencies).getRateForDate(
        'DKK',
        'ILS',
        '2026-12-05',
      ),
    ).toEqual({ from: 'DKK', to: 'ILS', date: '2026-12-05', rate: '0.45' });
    expect(
      published.find((row) => row.fromCurrency === 'USD')?.rate.toFixed(),
    ).toBe('3.6');
    await db.exchangeRate.createMany({
      data: [
        {
          tenantId: foreignTenantId,
          fromCurrency: 'EUR',
          toCurrency: 'ILS',
          rate: '999',
          source: 'manual',
          rateDate: new Date('2026-12-05'),
        },
        {
          tenantId: 'default',
          fromCurrency: 'CAD',
          toCurrency: 'ILS',
          rate: '999',
          source: 'manual',
          rateDate: new Date('2026-12-05'),
        },
        {
          tenantId: 'default',
          fromCurrency: 'NZD',
          toCurrency: 'ILS',
          rate: '999',
          source: 'open_exchange_rates',
          rateDate: new Date('2026-12-05'),
        },
        {
          tenantId,
          fromCurrency: 'EUR',
          toCurrency: 'ILS',
          rate: '0',
          source: 'manual',
          rateDate: new Date('2026-12-05'),
        },
      ],
    });
    // Inspect the same native Currency Rates workspace after a cold load.
    try {
      const coldCurrencies = new CurrenciesService(
        db,
        new AuditService(db, context, { get: () => null } as never),
        context,
      );
      const workspace = await coldCurrencies.getLatestRates();
      expect(
        workspace.latestRates.some(
          (row) => ['0', '999'].includes(row.rate) || 'tenantId' in row,
        ),
      ).toBe(false);
      expect(
        await coldCurrencies.getWorkspaceRateForDate(
          'NZD',
          'ILS',
          '2026-12-05',
        ),
      ).toBeNull();
      const history = new CurrenciesController(coldCurrencies);
      // The historically broken route now resolves a payload, so neither its
      // cross query nor its direct query may infer a hidden legacy shared rate.
      expect(await history.getRateForDate('NZD', 'USD', '2020-01-01')).toMatchObject({ rate: null });
      expect(await history.getRateForDate('CAD', 'USD', '2026-12-05')).toMatchObject({ rate: null });
      expect(await history.getRateForDate('DKK', 'USD', '2026-12-05')).toMatchObject({ rate: '0.01125' });
      await context.run('default', async () => {
        const defaults = new CurrenciesService(db, new AuditService(db, context, { get: () => null } as never), context);
        expect((await defaults.getLatestRates()).latestRates.some(row => row.source === 'open_exchange_rates')).toBe(false);
        expect(await defaults.getWorkspaceRateForDate('NZD', 'ILS', '2026-12-05')).toBeNull();
        expect(await defaults.getWorkspaceRateForDate('CAD', 'ILS', '2026-12-05')).toBe('999');
      });
      const trade = (key: string, currency: string, price?: number) =>
        trds.create(
          {
            mode: 'historical_completed',
            supplierCompanyName: 'Synthetic exporter',
            customerCompanyName: 'Synthetic importer',
            purchaseReference: key,
            purchaseDate: '2026-12-05',
            purchaseCurrencyCode: 'ILS',
            saleDate: '2026-12-05',
            saleCurrencyCode: currency,
            lines: [
              {
                description: key,
                quantity: 2,
                uom: 'pcs',
                saleUnitPrice: price,
                purchaseUnitPrice: 5,
              },
            ],
          },
          actor,
          randomUUID(),
        );
      const eur = await trade('Dec EUR historical sale', 'EUR', 125);
      const cad = await trade('Dec CAD sale without a rate', 'CAD', 50);
      const zero = await trade('Dec CAD explicit zero', 'CAD', 0);
      const unpriced = await trade('Dec unpriced USD sale', 'USD');
      const legacy = await trade(
        'Dec legacy sale with missing currency',
        'ILS',
        30,
      );
      const zeroPurchase = await trds.create(
        {
          mode: 'historical_completed',
          supplierCompanyName: 'Synthetic zero-total purchase supplier',
          purchaseReference: 'Dec purchase header explicitly zero',
          purchaseDate: '2026-12-05',
          purchaseCurrencyCode: 'CAD',
          purchaseTotalAmount: 0,
          lines: [
            {
              description: 'Included item with no price',
              quantity: 2,
              uom: 'pcs',
            },
          ],
        },
        actor,
        randomUUID(),
      );
      const missingQuantity = await trade(
        'Dec legacy row without quantity',
        'ILS',
        40,
      );
      await db.procDirectTradeRecord.update({
        where: { id: legacy.id },
        data: { saleCurrencyCode: null },
      });
      await db.procDirectTradeRecord.update({
        where: { id: missingQuantity.id },
        data: {
          linesJson: [
            {
              description: 'Known unit price',
              uom: 'pcs',
              saleUnitPrice: 40,
            },
          ],
        },
      });
      const query = { from: '2026-12-05', to: '2026-12-05', view: 'facts' };
      expect(await reports.sales(query, actor)).toMatchObject({
        missingRateLines: 1,
        missingCurrencyLines: 1,
        unknownAmountLines: 2,
        missingAmountReasons: [
          { reason: 'missing_quantity', lines: 1 },
          { reason: 'missing_trd_price', lines: 1 },
        ],
        rows: expect.arrayContaining([
          expect.objectContaining({
            documentId: eur.id,
            rate: '4.2',
            rateDate: '2026-12-02',
            rateBasis: 'prior_day',
            rateSource: 'manual',
            baseAmount: '1050',
          }),
          expect.objectContaining({
            documentId: cad.id,
            amount: '100',
            baseAmount: null,
            fxIssue: 'missing_rate',
          }),
          expect.objectContaining({
            documentId: zero.id,
            amount: '0',
            baseAmount: '0',
            rate: null,
          }),
          expect.objectContaining({
            documentId: unpriced.id,
            amount: null,
            amountIssue: 'missing_trd_price',
            baseAmount: null,
          }),
          expect.objectContaining({
            documentId: legacy.id,
            amount: '60',
            baseAmount: null,
            fxIssue: 'missing_currency',
          }),
        ]),
      });
      expect(
        await reports.sales(
          {
            ...query,
            coverage: 'missing_amount',
            amountIssue: 'missing_trd_price',
          },
          actor,
        ),
      ).toMatchObject({
        total: 1,
        rows: [
          {
            documentId: unpriced.id,
            href: '/app/trade-records/' + unpriced.id,
          },
        ],
      });
      expect(
        await reports.sales({ ...query, coverage: 'missing_rate' }, actor),
      ).toMatchObject({ total: 1, rows: [{ documentId: cad.id }] });
      expect(
        await reports.sales(
          { ...query, by: 'product', group: 'Dec EUR historical sale' },
          actor,
        ),
      ).toMatchObject({
        total: 1,
        missingRateLines: 0,
        unknownAmountLines: 0,
        missingAmountReasons: [],
      });
      expect(
        await reports.sales(
          {
            ...query,
            by: 'product',
            group: 'Dec EUR historical sale',
            coverage: 'missing_rate',
          },
          actor,
        ),
      ).toMatchObject({
        total: 0,
        missingRateLines: 0,
        unknownAmountLines: 0,
      });
      expect(await reports.purchases(query, actor)).toMatchObject({
        missingRateLines: 0,
        unknownAmountLines: 2,
        rows: expect.arrayContaining([
          expect.objectContaining({
            documentId: zeroPurchase.id,
            amount: '0',
            baseAmount: '0',
            rate: null,
          }),
          expect.objectContaining({
            documentId: zeroPurchase.id,
            amount: null,
            amountIssue: 'missing_trd_price',
          }),
          expect.objectContaining({
            documentId: eur.id,
            rate: '1',
            rateBasis: 'identity',
            amount: '10',
            baseAmount: '10',
          }),
        ]),
      });
      expect(
        await reports.sales(query, {
          ...actor,
          id: randomUUID(),
          roles: ['sales_manager'],
        }),
      ).toMatchObject({
        total: 0,
        missingRateLines: 0,
        unknownAmountLines: 0,
      });
      await expect(
        reports.purchases(query, {
          ...actor,
          permissions: ['purchase_order.read'],
        }),
      ).rejects.toMatchObject({ status: 403 });

      const res = {
        type: jest.fn().mockReturnThis(),
        attachment: jest.fn().mockReturnThis(),
        send: jest.fn(),
      };
      await reports.salesExcel(query, actor, res as unknown as HttpResponse);
      const workbook = new Workbook();
      await workbook.xlsx.load(res.send.mock.calls[0]![0]);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
        'Summary',
        'Months',
        'Top 10',
        'Facts',
        'Coverage',
      ]);
      const facts = workbook.getWorksheet('Facts')!;
      expect(facts.getRow(1).values).toEqual(
        expect.arrayContaining([
          'FX basis',
          'FX source',
          'Amount issue',
          'Source record',
        ]),
      );
      expect(facts.getColumn('P').values).toContain('prior_day');
      expect(
        workbook.getWorksheet('Coverage')!.getColumn('A').values,
      ).toContain('missing_trd_price');
    } finally {
      await db.exchangeRate.deleteMany({
        where: {
          tenantId: 'default',
          OR: [
            { fromCurrency: 'CAD', source: 'manual' },
            { fromCurrency: 'NZD', source: 'open_exchange_rates' },
          ],
          rateDate: new Date('2026-12-05'),
        },
      });
    }
  });

  itScoped('uses both authorized cross-currency legs as of the requested day on Currency Rates history', async () => {
    const history = new CurrenciesController(currencies);
    for (const [fromCurrency, rate, rateDate] of [
      ['GBP', '4', '2026-12-02'], ['CHF', '2', '2026-12-04'],
      ['GBP', '99', '2026-12-05'], ['CHF', '30', '2026-12-05'],
    ] as const) {
      await currencies.setManualRate({ fromCurrency, toCurrency: 'ILS', rate, rateDate }, actor);
    }
    expect(await history.getRateForDate('GBP', 'CHF', '2026-12-03')).toMatchObject({ rate: null });
    expect(await history.getRateForDate('GBP', 'CHF', '2026-12-04')).toMatchObject({ rate: '2' });
    expect(await history.getRateForDate('GBP', 'CHF', '2026-12-05')).toMatchObject({ rate: '3.3' });
    expect(await history.getRateForDate('ILS', 'GBP', '2026-12-04')).toMatchObject({ rate: '0.25' });
    expect(await history.getRateForDate('CHF', 'GBP', '2026-12-04')).toMatchObject({ rate: '0.5' });
    expect(await history.getRateForDate('gbp', 'GBP', '2026-12-01')).toMatchObject({ rate: '1' });
    expect(await history.getRateForDate('GBP', 'GBP', '2026-12-32')).toMatchObject({ rate: null });
    expect(await history.getRateForDate(['GBP', 'USD'] as unknown as string, 'CHF', '2026-12-04')).toMatchObject({ rate: null });
  });

});
