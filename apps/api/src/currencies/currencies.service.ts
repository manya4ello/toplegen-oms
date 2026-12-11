import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import type {
  CurrencyRatesWorkspace,
  ExchangeRateRecord,
  RateSource,
  SetManualRateRequest,
} from './currencies.types';

const SOURCE_PRIORITY: Record<string, number> = {
  open_exchange_rates: 1,
  open_exchange_rates_published: 1.5,
  bank_of_israel: 2,
  bank_of_israel_observed: 2,
  bank_of_israel_published: 2.5,
  central_bank_local: 3,  // reserved for phase 1.5
  manual: 4,
};

const AVAILABLE_CURRENCIES = [
  'USD', 'EUR', 'GBP', 'ILS',
  'RUB', 'CNY', 'CAD', 'CHF', 'JPY',
  'BYN', 'UAH', 'KZT', 'TRY', 'AED',
  // Bank of Israel coverage (FEAT-062 phase 1) — accept everything BI publishes
  'AUD', 'SEK', 'NOK', 'DKK', 'ZAR', 'JOD', 'LBP', 'EGP',
];
const BASE_CURRENCY = 'ILS';
const SHARED_ILS_RATE_SOURCES = [
  'bank_of_israel', 'bank_of_israel_published', 'bank_of_israel_observed',
  'open_exchange_rates_published',
];
const SHARED_DISPLAY_RATE_SOURCES = new Set([...SHARED_ILS_RATE_SOURCES, 'central_bank_rf']);
const UNVERIFIED_SHARED_RATE = { tenantId: 'default', source: 'open_exchange_rates' } as const;
type StoredExchangeRate = ExchangeRateRecord & { tenantId?: string };

function calendarDay(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? value : null;
}

function bankPublicationDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const day = calendarDay(value.slice(0, 10));
  return day && (value === day || (value[10] === 'T' && Number.isFinite(Date.parse(value)))) ? day : null;
}

export type ReportRateBasis = 'identity' | 'same_day' | 'prior_day';
export type ReportRate = { rate: string; rateDate: string; source: string; basis: ReportRateBasis };

const SEED_RATES: Array<{ fromCurrency: string; rate: string }> = [
  { fromCurrency: 'USD', rate: '3.680000' },
  { fromCurrency: 'EUR', rate: '3.950000' },
  { fromCurrency: 'RUB', rate: '0.041000' },
  { fromCurrency: 'CNY', rate: '0.510000' },
];

@Injectable()
export class CurrenciesService implements OnModuleInit {
  private readonly logger = new Logger(CurrenciesService.name);
  private rates: StoredExchangeRate[] = [];
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();
    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    this.rates = await this.loadFromPrisma();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.rates = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  /**
   * Convert to ILS, or return null when no rate is available (BUG-154). Callers
   * must EXCLUDE null from financial summaries — the previous behaviour returned
   * the amount unchanged (rate≈1.0), so e.g. TRY 500000 was counted as 500000
   * ILS, silently corrupting AR/AP totals.
   */
  async convertToIls(amount: number, fromCurrency: string): Promise<number | null> {
    await this.ensureCache();
    if (fromCurrency === 'ILS') return amount;
    const rate = this.bestRateToIls(fromCurrency);
    if (rate === null) return null;
    return parseFloat((amount * rate).toFixed(2));
  }

  /**
   * Cross-currency conversion via the ILS pivot.
   *
   *   A → C  =  (A → ILS)  /  (1 unit of C in ILS)
   *
   * Returns null when either leg is missing — callers (e.g. comparison
   * matrix) should leave their derived field empty rather than show a
   * misleading number. Identity case (`from === to`) still returns the
   * input unchanged.
   */
  async convertCross(
    amount: number,
    fromCurrency: string,
    toCurrency: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<number | null> {
    if (fromCurrency === toCurrency) return amount;
    const rate = await this.getCrossRate(fromCurrency, toCurrency, transaction);
    if (rate === null) return null;
    return parseFloat((amount * rate).toFixed(2));
  }

  /**
   * Return an unrounded multiplier for a currency pair.
   *
   * Matrix-style consumers use this once per distinct pair and apply the
   * multiplier to many monetary rows. Keeping rounding at the final amount
   * preserves the existing `convertCross` result without repeating cache
   * resolution for every cell.
   */
  async getCrossRate(
    fromCurrency: string,
    toCurrency: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<number | null> {
    if (!transaction) await this.ensureCache();
    if (fromCurrency === toCurrency) return 1;
    const rates = transaction ? await this.loadFromPrisma(transaction) : this.rates;
    const fromRate = this.bestRateToIls(fromCurrency, rates);
    const toRate = this.bestRateToIls(toCurrency, rates);
    if (fromRate === null || toRate === null || toRate === 0) return null;
    return fromRate / toRate;
  }

  async getDecimalCrossRate(from: string, to: string, tx: Prisma.TransactionClient): Promise<string | null> {
    if (from === to) return '1';
    const rates = await this.loadFromPrisma(tx);
    const numerator = this.bestRateTextToIls(from, rates);
    const denominator = this.bestRateTextToIls(to, rates);
    if (!numerator || !denominator || new Prisma.Decimal(denominator).lte(0)) return null;
    return new Prisma.Decimal(numerator).dividedBy(denominator).toFixed();
  }

  /** Best rate (highest source priority, then latest date) for X→ILS. */
  private bestRateToIls(currency: string, rates = this.rates): number | null {
    const best = this.bestRateTextToIls(currency, rates);
    const value = best === null ? NaN : Number(best);
    return Number.isFinite(value) ? value : null;
  }

  private bestRateTextToIls(currency: string, rates = this.rates): string | null {
    if (currency === 'ILS') return '1';
    const candidates = rates.filter(
      (r) => r.fromCurrency === currency && r.toCurrency === 'ILS',
    );
    if (!candidates.length) return null;
    // BUG-154: freshest rate wins; source priority is only the tie-break for the
    // SAME date. Previously priority came first, so a stale manual override beat
    // a fresh bank rate forever — a manual rate from last month kept overriding
    // today's automatic fetch.
    candidates.sort((a, b) => {
      if (a.rateDate > b.rateDate) return -1;
      if (a.rateDate < b.rateDate) return 1;
      const pa = SOURCE_PRIORITY[a.source] ?? 0;
      const pb = SOURCE_PRIORITY[b.source] ?? 0;
      return pb - pa; // same date → higher priority (manual override) wins
    });
    const best = candidates[0];
    if (!best) return null;
    return best.rate;
  }

  async getLatestRates(): Promise<CurrencyRatesWorkspace> {
    await this.ensureCache();
    const latestByPair = new Map<string, ExchangeRateRecord>();

    // For each currency pair, surface the freshest record. Tie-break on
    // createdAt so that a same-day fetch (e.g. Bank of Israel) overrides
    // an older manual entry with the same rateDate. Without this, a
    // user-entered manual rate stays "stuck" in the UI even after the
    // automatic fetch runs (BUG-101).
    const tenantId = this.tenantContext.getTenantId();
    for (const rate of this.rates) {
      const { tenantId: owner, ...record } = rate;
      if (owner === UNVERIFIED_SHARED_RATE.tenantId && record.source === UNVERIFIED_SHARED_RATE.source) continue;
      if (owner && owner !== tenantId && (owner !== 'default' || !SHARED_DISPLAY_RATE_SOURCES.has(record.source))) continue;
      if (!Number.isFinite(Number(record.rate)) || Number(record.rate) <= 0) continue;
      const key = `${record.fromCurrency}:${record.toCurrency}`;
      const existing = latestByPair.get(key);
      if (!existing) {
        latestByPair.set(key, record);
        continue;
      }
      if (record.rateDate > existing.rateDate) {
        latestByPair.set(key, record);
        continue;
      }
      if (record.rateDate === existing.rateDate && record.createdAt > existing.createdAt) {
        latestByPair.set(key, record);
      }
    }

    return {
      baseCurrency: 'ILS',
      latestRates: Array.from(latestByPair.values()),
      availableCurrencies: AVAILABLE_CURRENCIES,
    };
  }

  async getWorkspaceRateForDate(from: string, to: string, date: string): Promise<string | null> {
    if (typeof from !== 'string' || typeof to !== 'string' || typeof date !== 'string' || !calendarDay(date))
      return null;
    const source = from.trim().toUpperCase();
    const target = to.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(source) || !/^[A-Z]{3}$/.test(target)) return null;
    if (source === target) return '1';
    if (!this.prismaService.connectionEnabled) return null;

    const rateFor = await this.reportRatesToIls([source, target], date);
    const sourceRate = rateFor(source, date);
    const targetRate = rateFor(target, date);
    if (!sourceRate || !targetRate) return null;
    return new Prisma.Decimal(sourceRate.rate).div(targetRate.rate).toFixed();
  }

  async getRateForDate(from: string, to: string, date: string, transaction?: Prisma.TransactionClient): Promise<string | null> {
    const evidence = await this.getRateEvidenceForDate(from, to, date, transaction);
    return evidence?.rate ?? null;
  }

  async getRateEvidenceForDate(
    from: string,
    to: string,
    date: string,
    transaction?: Prisma.TransactionClient,
  ): Promise<{
    rate: string;
    rateDate: string;
    source: string;
  } | null> {
    if (!transaction) await this.ensureCache();
    if (from === to) {
      return { rate: '1', rateDate: date, source: 'identity' };
    }
    if (to !== 'ILS') {
      const crossRate = await this.getCrossRate(from, to, transaction);
      return crossRate === null
        ? null
        : {
            rate: crossRate.toString(),
            rateDate: date,
            source: 'cross_via_ils',
          };
    }
    const rates = transaction ? await this.loadFromPrisma(transaction) : this.rates;
    const candidates = rates
      .filter((r) => r.fromCurrency === from && r.toCurrency === to && r.rateDate <= date)
      .sort((a, b) => {
        if (a.rateDate !== b.rateDate) return a.rateDate > b.rateDate ? -1 : 1;
        return (SOURCE_PRIORITY[b.source] ?? 0) - (SOURCE_PRIORITY[a.source] ?? 0);
      });

    const best = candidates[0];
    return best
      ? { rate: best.rate, rateDate: best.rateDate, source: best.source }
      : null;
  }

  /** Load the persisted reporting register once. Only the native shared
   * automatic ILS feeds cross tenant boundaries. */
  async reportRatesToIls(currencies: string[], through: string) {
    const tenantId = this.tenantContext.getTenantId();
    const codes = [...new Set(currencies.map(c => c.trim().toUpperCase()))]
      .filter(c => /^[A-Z]{3}$/.test(c) && c !== BASE_CURRENCY);
    const nextDay = new Date(through + 'T00:00:00Z');
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const rates = codes.length ? await this.prismaService.exchangeRate.findMany({
      where: {
        // Tell the global Prisma guard the intentional query scope. The OR
        // below still limits shared rows to the approved automatic feeds.
        tenantId: { in: [tenantId, 'default'] },
        NOT: UNVERIFIED_SHARED_RATE,
        OR: [
          { tenantId },
          { tenantId: 'default', source: { in: SHARED_ILS_RATE_SOURCES } },
        ],
        fromCurrency: { in: codes },
        toCurrency: BASE_CURRENCY,
        rate: { gt: 0 },
        rateDate: { lt: nextDay },
      },
      select: { tenantId: true, fromCurrency: true, rateDate: true, rate: true, source: true, createdAt: true },
      orderBy: [{ rateDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }) : [];
    type Candidate = Omit<ReportRate, 'basis'> & { priority: number; createdAt: number };
    const index = new Map<string, Candidate[]>();
    for (const stored of rates) {
      if (!stored.rate.isFinite() || !stored.rate.gt(0)) continue;
      const rateDate = stored.rateDate.toISOString().slice(0, 10);
      const entries = index.get(stored.fromCurrency) ?? [];
      const previous = entries.at(-1);
      const priority = 2 * (SOURCE_PRIORITY[stored.source] ?? 0) + Number(stored.tenantId === tenantId);
      const createdAt = stored.createdAt.getTime();
      if (previous?.rateDate === rateDate) {
        if (previous.priority > priority || (previous.priority === priority && previous.createdAt > createdAt)) continue;
        entries.pop();
      }
      entries.push({ rateDate, rate: stored.rate.toFixed(), source: stored.source, priority, createdAt });
      index.set(stored.fromCurrency, entries);
    }
    return (currency: string, day: string): ReportRate | null => {
      const code = currency.trim().toUpperCase();
      if (code === BASE_CURRENCY) return { rate: '1', rateDate: day, source: 'identity', basis: 'identity' };
      const entries = index.get(code) ?? [];
      let lo = 0;
      let hi = entries.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (entries[mid]!.rateDate <= day) lo = mid + 1;
        else hi = mid;
      }
      const found = entries[lo - 1];
      if (!found) return null;
      return {
        rate: found.rate, rateDate: found.rateDate, source: found.source,
        basis: found.rateDate === day ? 'same_day' : 'prior_day',
      };
    };
  }

  async setManualRate(
    input: SetManualRateRequest,
    actor: AuthUser,
  ): Promise<CurrencyRatesWorkspace> {
    const record = await this.persistRate({
      fromCurrency: input.fromCurrency.trim().toUpperCase(),
      toCurrency: input.toCurrency.trim().toUpperCase(),
      rate: input.rate,
      rateDate: input.rateDate,
      source: 'manual',
    });

    this.upsertInMemory(record);

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'currency.rate_set_manual',
      entityType: 'exchange_rate',
      entityLabel: `${record.fromCurrency}/${record.toCurrency} ${record.rateDate}`,
      detail: {
        fromCurrency: record.fromCurrency,
        toCurrency: record.toCurrency,
        rate: record.rate,
        rateDate: record.rateDate,
      },
    });

    return this.getLatestRates();
  }

  /**
   * Fetch daily FX rates from the Bank of Israel PublicApi.
   * The old edge.boi.org.il SDMX endpoint started returning 404 in 2026 —
   * switched to www.boi.org.il/PublicApi/GetExchangeRates which returns a
   * simple JSON array and is more stable.
   *
   * Returns { persisted, warnings } so the HTTP endpoint can tell the
   * caller whether anything was actually updated (previously the service
   * silently returned void on failure).
   */
  async fetchBankOfIsrael(): Promise<{ persisted: number; warnings: string[] }> {
    const url = 'https://www.boi.org.il/PublicApi/GetExchangeRates';
    const warnings: string[] = [];

    let json: unknown;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        const msg = `Bank of Israel API returned ${res.status}`;
        this.logger.warn(msg);
        warnings.push(msg);
        return { persisted: 0, warnings };
      }
      json = await res.json();
    } catch (err) {
      const msg = `Bank of Israel API unavailable: ${err instanceof Error ? err.message : String(err)}`;
      this.logger.warn(msg);
      warnings.push(msg);
      return { persisted: 0, warnings };
    }

    try {
      const parsed = json as {
        exchangeRates?: Array<{
          key: string;           // currency code, e.g. "USD"
          currentExchangeRate: number;
          unit?: number;         // e.g. 100 for JPY (rate per 100 JPY)
          lastUpdate?: string;
        }>;
      };

      const rows = parsed?.exchangeRates ?? [];
      if (rows.length === 0) {
        warnings.push('Bank of Israel response contained no exchange rates');
        this.logger.warn(warnings[warnings.length - 1]!);
        return { persisted: 0, warnings };
      }

      const today = new Date().toISOString().slice(0, 10);
      let persisted = 0;

      // Per-currency isolation (BUG-101): a failure on one currency must not
      // block the rest. Previously a single throw aborted the whole loop,
      // so e.g. EUR could persist while USD silently disappeared.
      // FEAT-062 phase 1: persist every currency BI publishes — UI can
      // filter to a per-tenant whitelist later.
      for (const row of rows) {
        if (!row?.key || typeof row.key !== 'string') continue;
        try {
          if (typeof row.currentExchangeRate !== 'number' || !Number.isFinite(row.currentExchangeRate) || row.currentExchangeRate <= 0) {
            warnings.push(`${row.key}: invalid rate value`);
            continue;
          }
          const publicationSupplied = row.lastUpdate !== undefined && row.lastUpdate !== null && row.lastUpdate !== '';
          const published = bankPublicationDay(row.lastUpdate);
          if (publicationSupplied && (!published || published > today)) {
            warnings.push(`${row.key}: invalid or future publication date`);
            continue;
          }
          const unit = row.unit ?? 1;
          if (typeof unit !== 'number' || !Number.isFinite(unit) || unit <= 0) {
            warnings.push(`${row.key}: invalid rate unit`);
            continue;
          }
          const rate = (row.currentExchangeRate / unit).toFixed(6);
          if (Number(rate) <= 0) {
            warnings.push(`${row.key}: invalid per-unit rate`);
            continue;
          }
          const record = await this.persistRate({
            fromCurrency: row.key,
            toCurrency: BASE_CURRENCY,
            rate,
            rateDate: published ?? today,
            source: published ? 'bank_of_israel_published' : 'bank_of_israel_observed',
          });
          this.upsertInMemory(record);
          persisted++;
        } catch (e) {
          const msg = `${row.key}: ${e instanceof Error ? e.message : String(e)}`;
          this.logger.warn(`Bank of Israel persist failed for ${msg}`);
          warnings.push(msg);
        }
      }

      this.logger.log(`Bank of Israel fetch complete, persisted ${persisted} rate(s)`);
      if (persisted === 0) {
        warnings.push('Response parsed but no USD/EUR entries were found');
      }
      return { persisted, warnings };
    } catch (err) {
      const msg = `Failed to parse Bank of Israel response: ${err instanceof Error ? err.message : String(err)}`;
      this.logger.warn(msg);
      warnings.push(msg);
      return { persisted: 0, warnings };
    }
  }

  async fetchOpenExchangeRates(): Promise<void> {
    let json: unknown;
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/USD', {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        this.logger.warn(`open.er-api returned ${res.status}`);
        return;
      }
      json = await res.json();
    } catch (err) {
      this.logger.warn(`open.er-api unavailable: ${String(err)}`);
      return;
    }

    try {
      const parsed = json as {
        result?: string;
        base_code?: string;
        time_last_update_unix?: number;
        rates?: Record<string, number>;
      };
      if (parsed.result !== 'success' || parsed.base_code !== 'USD' || !parsed.rates
        || (parsed.rates.USD !== undefined && parsed.rates.USD !== 1)) {
        this.logger.warn('open.er-api: unexpected USD response shape');
        return;
      }
      const usdToIls = parsed.rates.ILS;
      const publishedAt = parsed.time_last_update_unix;
      if (typeof usdToIls !== 'number' || !Number.isFinite(usdToIls) || usdToIls <= 0
        || typeof publishedAt !== 'number' || !Number.isSafeInteger(publishedAt)
        || publishedAt <= 0 || publishedAt * 1000 > Date.now()) {
        this.logger.warn('open.er-api: missing or invalid published date or USD to ILS rate');
        return;
      }
      const rateDate = new Date(publishedAt * 1000).toISOString().slice(0, 10);
      const anchor = new Prisma.Decimal(usdToIls);
      let persisted = 0;

      for (const [currency, rateVsUsd] of Object.entries({ ...parsed.rates, USD: 1 })) {
        if (currency === BASE_CURRENCY || !/^[A-Z]{3}$/.test(currency)) continue;
        if (!Number.isFinite(rateVsUsd) || rateVsUsd <= 0) continue;

        // Both quotes come from this published USD snapshot. Tenant overrides
        // must never influence an automatically shared derived rate.
        const rate = anchor.div(rateVsUsd).toFixed(6);
        if (Number(rate) <= 0) continue;
        const record = await this.persistRate({
          fromCurrency: currency,
          toCurrency: BASE_CURRENCY,
          rate,
          rateDate,
          source: 'open_exchange_rates_published',
        });
        this.upsertInMemory(record);
        persisted++;
      }

      this.logger.log(`open.er-api fetch complete, persisted ${persisted} rate(s)`);
    } catch (err) {
      this.logger.warn(`Failed to parse open.er-api response: ${String(err)}`);
    }
  }

  @Cron('0 9 * * *')
  async scheduledFetch(): Promise<void> {
    this.logger.log('Scheduled currency fetch triggered');

    // Pick providers based on which tenant countries are present (BUG-109).
    // Always fetch open.er-api as the catch-all aggregator. National banks
    // are added conditionally so a single-country deployment doesn't make
    // pointless requests, and so adding a new country only requires
    // touching the country list here + the provider mapping.
    const tenantCountries = await this.distinctTenantCountries();
    const fetchPromises: Array<Promise<unknown>> = [];

    // Israeli tenants → Bank of Israel (authoritative for ILS pairs).
    // Always fetched if at least one IL tenant exists, OR as a baseline
    // fallback when no tenants exist yet (fresh deploy).
    if (tenantCountries.includes('IL') || tenantCountries.length === 0) {
      fetchPromises.push(this.fetchBankOfIsrael());
    }

    // Russian tenants → Central Bank of Russia (authoritative for RUB).
    if (tenantCountries.includes('RU')) {
      fetchPromises.push(this.fetchCentralBankRussia());
    }

    // Wait for national-bank fetches to settle so open.er-api fallback can
    // anchor to fresh USD/ILS rate from BOI when available.
    await Promise.allSettled(fetchPromises);

    // Aggregator — always runs, covers everything else.
    await this.fetchOpenExchangeRates();
  }

  private async distinctTenantCountries(): Promise<string[]> {
    if (!this.prismaService.connectionEnabled) return [];
    const rows = await this.prismaService.tenant.findMany({
      select: { country: true },
      distinct: ['country'],
    });
    return rows.map((r) => r.country.toUpperCase());
  }

  /**
   * Fetch daily FX rates from the Central Bank of Russia (BUG-109).
   *
   * cbr.ru/scripts/XML_daily.asp returns a small XML document with the
   * official RUB rates for every foreign currency the CBR tracks. We
   * persist them as `fromCurrency=<XXX>, toCurrency=RUB, source='central_bank_rf'`
   * so RU-tenant code paths can pull authoritative RUB rates directly
   * without a USD↔ILS detour.
   *
   * Per-currency error isolation mirrors fetchBankOfIsrael — one bad row
   * doesn't sink the whole fetch.
   */
  async fetchCentralBankRussia(): Promise<{ persisted: number; warnings: string[] }> {
    const url = 'https://www.cbr.ru/scripts/XML_daily.asp';
    const warnings: string[] = [];

    let xml: string;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        const msg = `CBR API returned ${res.status}`;
        this.logger.warn(msg);
        warnings.push(msg);
        return { persisted: 0, warnings };
      }
      // CBR serves XML in windows-1251 by default; we ask for UTF-8 via
      // text() and let fetch's character handling do its best — we only
      // read CharCode (ASCII) and Value (digits + comma) which are safe
      // in either encoding.
      xml = await res.text();
    } catch (err) {
      const msg = `CBR API unavailable: ${err instanceof Error ? err.message : String(err)}`;
      this.logger.warn(msg);
      warnings.push(msg);
      return { persisted: 0, warnings };
    }

    // Parse with regex — XML structure is fixed and minimal, no need to
    // add a dependency. Match each <Valute>...</Valute> block, then
    // extract CharCode, Nominal, Value.
    const valuteBlocks = xml.match(/<Valute[\s\S]*?<\/Valute>/g) ?? [];
    if (valuteBlocks.length === 0) {
      warnings.push('CBR response contained no Valute entries');
      this.logger.warn(warnings[warnings.length - 1]!);
      return { persisted: 0, warnings };
    }

    const today = new Date().toISOString().slice(0, 10);
    let persisted = 0;

    for (const block of valuteBlocks) {
      try {
        const charCode = block.match(/<CharCode>([A-Z]{3})<\/CharCode>/)?.[1];
        const nominal = Number(block.match(/<Nominal>(\d+)<\/Nominal>/)?.[1] ?? '1');
        const valueRaw = block.match(/<Value>([\d,.]+)<\/Value>/)?.[1];
        if (!charCode || !valueRaw) continue;

        const value = Number(valueRaw.replace(',', '.'));
        if (!Number.isFinite(value) || value <= 0 || nominal <= 0) {
          warnings.push(`${charCode}: invalid value/nominal`);
          continue;
        }

        const ratePerUnit = value / nominal; // RUB per 1 unit of foreign currency

        const record = await this.persistRate({
          fromCurrency: charCode,
          toCurrency: 'RUB',
          rate: ratePerUnit.toFixed(6),
          rateDate: today,
          source: 'central_bank_rf',
        });
        this.upsertInMemory(record);
        persisted++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.logger.warn(`CBR persist failed: ${msg}`);
        warnings.push(msg);
      }
    }

    this.logger.log(`CBR fetch complete, persisted ${persisted} rate(s)`);
    return { persisted, warnings };
  }

  private upsertInMemory(record: StoredExchangeRate): void {
    const idx = this.rates.findIndex(
      (r) =>
        r.tenantId === record.tenantId &&
        r.fromCurrency === record.fromCurrency &&
        r.toCurrency === record.toCurrency &&
        r.rateDate === record.rateDate &&
        r.source === record.source,
    );
    if (idx >= 0) {
      this.rates[idx] = record;
    } else {
      this.rates.push(record);
    }
  }

  private async persistRate(input: {
    fromCurrency: string;
    toCurrency: string;
    rate: string;
    rateDate: string;
    source: RateSource;
  }): Promise<StoredExchangeRate> {
    if (!this.prismaService.connectionEnabled) {
      return {
        id: Math.random().toString(36).slice(2),
        fromCurrency: input.fromCurrency,
        toCurrency: input.toCurrency,
        rate: input.rate,
        rateDate: input.rateDate,
        source: input.source,
        createdAt: new Date().toISOString(),
      };
    }

    const rateDateObj = new Date(input.rateDate + 'T00:00:00.000Z');

    // Auto-fetched rates are global infrastructure, owned by 'default'
    // (the literal tenantId fallback). Manual rates are per-tenant
    // overrides. The unique constraint is shared (no tenantId), so the
    // first tenant to fetch a (currency, date, source) tuple effectively
    // owned the row before this fix — bug fixed by always writing
    // automatic sources under 'default' regardless of caller context.
    const tenantId = input.source === 'manual'
      ? this.tenantContext.getTenantId()
      : 'default';

    // BUG-154: tenantId is now part of the unique key, so a manual override is
    // scoped to its tenant and can never overwrite another tenant's manual rate;
    // automatic sources share the single tenantId='default' row.
    const result = await this.prismaService.exchangeRate.upsert({
      where: {
        tenantId_fromCurrency_toCurrency_rateDate_source: {
          tenantId,
          fromCurrency: input.fromCurrency,
          toCurrency: input.toCurrency,
          rateDate: rateDateObj,
          source: input.source,
        },
      },
      update: { rate: input.rate },
      create: {
        tenantId,
        fromCurrency: input.fromCurrency,
        toCurrency: input.toCurrency,
        rate: input.rate,
        rateDate: rateDateObj,
        source: input.source,
      },
    });

    return this.mapRecord(result);
  }

  private async seedIfNeeded(): Promise<void> {
    if (process.env.DATABASE_BASELINE_SEED === 'false') {
      return;
    }

    const count = await this.prismaService.exchangeRate.count();
    if (count > 0) {
      return;
    }

    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const rateDateObj = new Date(
      `${yesterday.toISOString().slice(0, 10)}T00:00:00.000Z`,
    );

    const tenantId = this.tenantContext.getTenantId();
    await this.prismaService.exchangeRate.createMany({
      data: SEED_RATES.map(({ fromCurrency, rate }) => ({
        tenantId,
        fromCurrency,
        toCurrency: BASE_CURRENCY,
        rate,
        rateDate: rateDateObj,
        source: 'manual',
      })),
      skipDuplicates: true,
    });
  }

  private async loadFromPrisma(transaction?: Prisma.TransactionClient): Promise<StoredExchangeRate[]> {
    // Auto-fetched rates (BOI/CBR/open.er-api) live under the literal
    // 'default' tenantId — they're shared infrastructure, not per-tenant
    // data. Manual rates entered via the UI live under the actual tenantId
    // so they can override the shared rate. We surface both, ordered so
    // getLatestRates' tie-break (latest createdAt) picks the freshest.
    const tenantId = this.tenantContext.getTenantId();
    const rows = await (transaction ?? this.prismaService).exchangeRate.findMany({
      where: { tenantId: { in: ['default', tenantId] } },
      orderBy: [{ rateDate: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map((r) => this.mapRecord(r));
  }

  private mapRecord(r: {
    id: string;
    tenantId?: string;
    fromCurrency: string;
    toCurrency: string;
    rate: { toString(): string };
    rateDate: Date;
    source: string;
    createdAt: Date;
  }): StoredExchangeRate {
    return {
      id: r.id,
      tenantId: r.tenantId,
      fromCurrency: r.fromCurrency,
      toCurrency: r.toCurrency,
      rate: r.rate.toString(),
      rateDate: r.rateDate.toISOString().slice(0, 10),
      source: r.source as RateSource,
      createdAt: r.createdAt.toISOString(),
    };
  }
}
