-- FEAT-088: Procurement comparison matrix backing tables.
--
-- Three new tables, no breaking changes to existing procurement models:
--   proc_demand_groups       — comparison sessions (header)
--   proc_demand_group_items  — rows of the matrix (the things we need)
--   proc_supplier_offer_lines — cells of the matrix (per-supplier prices)

CREATE TABLE "proc_demand_groups" (
  "id"                     UUID         NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"               TEXT         NOT NULL DEFAULT 'default',
  "label"                  TEXT         NOT NULL,
  "status"                 TEXT         NOT NULL DEFAULT 'open',
  "baseCurrency"           TEXT         NOT NULL DEFAULT 'USD',
  "deadlineAt"             TIMESTAMP(3),
  "sourceRfqIdsJson"       JSONB,
  "sourceOrderLineIdsJson" JSONB,
  "notes"                  TEXT,
  "awardedAt"              TIMESTAMP(3),
  "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"              TIMESTAMP(3) NOT NULL,

  CONSTRAINT "proc_demand_groups_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "proc_demand_groups_tenantId_idx" ON "proc_demand_groups"("tenantId");
CREATE INDEX "proc_demand_groups_status_idx" ON "proc_demand_groups"("status");

CREATE TABLE "proc_demand_group_items" (
  "id"            UUID            NOT NULL DEFAULT gen_random_uuid(),
  "demandGroupId" UUID            NOT NULL,
  "productId"     TEXT,
  "sku"           TEXT,
  "description"   TEXT            NOT NULL,
  "needQty"       DECIMAL(18, 6)  NOT NULL,
  "awardedQty"    DECIMAL(18, 6)  NOT NULL DEFAULT 0,
  "uom"           TEXT            NOT NULL,
  "dueDate"       TIMESTAMP(3),
  "sourceType"    TEXT,
  "sourceId"      UUID,
  "createdAt"     TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3)    NOT NULL,

  CONSTRAINT "proc_demand_group_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "proc_demand_group_items_demandGroupId_fkey"
    FOREIGN KEY ("demandGroupId") REFERENCES "proc_demand_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "proc_demand_group_items_demandGroupId_idx" ON "proc_demand_group_items"("demandGroupId");

CREATE TABLE "proc_supplier_offer_lines" (
  "id"                   UUID            NOT NULL DEFAULT gen_random_uuid(),
  "offerId"              UUID            NOT NULL,
  "demandItemId"         UUID,
  "productId"            TEXT,
  "sku"                  TEXT,
  "description"          TEXT,
  "unitPrice"            DECIMAL(18, 6)  NOT NULL,
  "currency"             TEXT            NOT NULL DEFAULT 'USD',
  "unitPriceBase"        DECIMAL(18, 6),
  "leadDays"             INTEGER,
  "moq"                  DECIMAL(18, 6),
  "multiples"            DECIMAL(18, 6),
  "validUntil"           TIMESTAMP(3),
  "alternativeProductId" UUID,
  "createdAt"            TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3)    NOT NULL,

  CONSTRAINT "proc_supplier_offer_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "proc_supplier_offer_lines_offerId_fkey"
    FOREIGN KEY ("offerId") REFERENCES "proc_supplier_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "proc_supplier_offer_lines_demandItemId_fkey"
    FOREIGN KEY ("demandItemId") REFERENCES "proc_demand_group_items"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "proc_supplier_offer_lines_offerId_idx" ON "proc_supplier_offer_lines"("offerId");
CREATE INDEX "proc_supplier_offer_lines_demandItemId_idx" ON "proc_supplier_offer_lines"("demandItemId");
