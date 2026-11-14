-- BUG-154: the exchange_rates unique key was ([fromCurrency, toCurrency,
-- rateDate, source]) with no tenantId, so a MANUAL rate entered by one tenant
-- for a (currency, date, source='manual') tuple overwrote another tenant's
-- manual override on the same tuple (upsert hit the shared row). Add tenantId to
-- the unique key so manual per-tenant overrides are isolated; auto-fetched rows
-- still live under tenantId='default' (one shared infrastructure row).
--
-- (The ..._key object is a plain unique index created by Prisma @@unique;
-- DROP INDEX is the correct drop for it.)

DROP INDEX "exchange_rates_fromCurrency_toCurrency_rateDate_source_key";
CREATE UNIQUE INDEX "exchange_rates_tenantId_fromCurrency_toCurrency_rateDate_source_key"
  ON "exchange_rates"("tenantId", "fromCurrency", "toCurrency", "rateDate", "source");
