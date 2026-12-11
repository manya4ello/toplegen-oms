CREATE TABLE "proc_direct_trade_payments" (
  "id" UUID PRIMARY KEY,
  "tenantId" TEXT NOT NULL,
  "recordId" UUID NOT NULL REFERENCES "proc_direct_trade_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "direction" TEXT NOT NULL CHECK ("direction" IN ('incoming', 'outgoing')),
  "paymentDate" DATE NOT NULL,
  "amount" DECIMAL(18,2) NOT NULL CHECK ("amount" > 0),
  "currencyCode" TEXT NOT NULL,
  "payer" TEXT NOT NULL,
  "payee" TEXT NOT NULL,
  "bank" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "attachmentId" UUID REFERENCES "attachments"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "balanceEventId" UUID REFERENCES "fin_balance_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdBy" UUID NOT NULL,
  "operationHash" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "proc_direct_trade_payments_balanceEventId_key" ON "proc_direct_trade_payments" ("balanceEventId");
CREATE UNIQUE INDEX "proc_trade_payment_operation_key" ON "proc_direct_trade_payments" ("tenantId", "recordId", "createdBy", "operationHash");
CREATE INDEX "proc_direct_trade_payments_tenantId_recordId_direction_idx" ON "proc_direct_trade_payments" ("tenantId", "recordId", "direction");

ALTER TABLE "proc_direct_trade_records"
  ADD COLUMN "incomingPaymentStatus" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "outgoingPaymentStatus" TEXT NOT NULL DEFAULT 'unknown';

-- A mixed-currency payment is evidence, but cannot be compared to the trade total without an FX policy.
CREATE FUNCTION proc_trade_payment_status(trade_tenant TEXT, trade_id UUID, side TEXT, currency TEXT, total DECIMAL)
RETURNS TEXT LANGUAGE SQL STABLE AS $$
  SELECT CASE WHEN COUNT(*) = 0 THEN 'unknown'
              WHEN total IS NULL OR currency IS NULL OR bool_or("currencyCode" <> currency) THEN 'recorded'
              WHEN SUM(amount) < total THEN 'partial'
              WHEN SUM(amount) = total THEN 'paid'
              ELSE 'excess' END
    FROM proc_direct_trade_payments WHERE "tenantId" = trade_tenant AND "recordId" = trade_id AND direction = side;
$$;
CREATE FUNCTION proc_trade_refresh_payment_status() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW."incomingPaymentStatus" := proc_trade_payment_status(NEW."tenantId", NEW.id, 'incoming', NEW."saleCurrencyCode", NEW."saleTotalAmount");
  NEW."outgoingPaymentStatus" := proc_trade_payment_status(NEW."tenantId", NEW.id, 'outgoing', NEW."purchaseCurrencyCode", NEW."purchaseTotalAmount");
  RETURN NEW;
END $$;
CREATE TRIGGER proc_trade_refresh_payment_status BEFORE UPDATE OF "saleCurrencyCode", "saleTotalAmount", "purchaseCurrencyCode", "purchaseTotalAmount" ON proc_direct_trade_records
FOR EACH ROW EXECUTE FUNCTION proc_trade_refresh_payment_status();

CREATE FUNCTION proc_trade_payment_inserted() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE proc_direct_trade_records SET
    "incomingPaymentStatus" = proc_trade_payment_status("tenantId", id, 'incoming', "saleCurrencyCode", "saleTotalAmount"),
    "outgoingPaymentStatus" = proc_trade_payment_status("tenantId", id, 'outgoing', "purchaseCurrencyCode", "purchaseTotalAmount")
  WHERE id = NEW."recordId" AND "tenantId" = NEW."tenantId";
  RETURN NEW;
END $$;
CREATE TRIGGER proc_trade_payment_inserted AFTER INSERT ON proc_direct_trade_payments
FOR EACH ROW EXECUTE FUNCTION proc_trade_payment_inserted();
