export type RateSource =
  | 'manual'
  | 'bank_of_israel'
  | 'bank_of_israel_published'
  | 'bank_of_israel_observed'
  | 'central_bank_rf'
  | 'ecb'
  | 'open_exchange_rates'
  | 'open_exchange_rates_published'
  | 'central_bank_local';

export interface ExchangeRateRecord {
  id: string;
  fromCurrency: string;
  toCurrency: string;
  rate: string;           // Decimal as string
  rateDate: string;       // ISO date string YYYY-MM-DD
  source: RateSource;
  createdAt: string;
}

export interface CurrencyRatesWorkspace {
  baseCurrency: 'ILS';
  latestRates: ExchangeRateRecord[];
  availableCurrencies: string[];
}

export interface SetManualRateRequest {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  rateDate: string;      // YYYY-MM-DD
}
