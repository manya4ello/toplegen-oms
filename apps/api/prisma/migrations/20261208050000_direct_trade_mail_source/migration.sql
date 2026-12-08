ALTER TABLE "proc_direct_trade_records" ADD COLUMN "sourceMailJson" JSONB;
CREATE INDEX "sales_intake_messages_connector_external_id_idx"
  ON "sales_intake_messages" ("connectorId", "externalMessageId");
