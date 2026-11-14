-- BUG-133 (part 2): the same per-tenant document-number defect for the four
-- sibling business numbers that were missed in 20260611000001. Each was
-- globally @unique but generated per-tenant (from a tenant-scoped in-memory
-- list / per-tenant count), so a new tenant's first claim/trial/ticket/
-- inventory-movement (CLM-2026-0001 / TRL-2026-0001 / TKT-00001 / INV-2026-00001)
-- collided with an existing tenant's number and the insert failed.
-- Replace each global single-column unique index with a composite
-- ([tenantId, <no>]). (Verified on prod: plain unique indexes, not constraints.)

DROP INDEX "claims_claimNo_key";
CREATE UNIQUE INDEX "claims_tenantId_claimNo_key" ON "claims"("tenantId", "claimNo");

DROP INDEX "trial_cases_caseNo_key";
CREATE UNIQUE INDEX "trial_cases_tenantId_caseNo_key" ON "trial_cases"("tenantId", "caseNo");

DROP INDEX "support_tickets_ticketNo_key";
CREATE UNIQUE INDEX "support_tickets_tenantId_ticketNo_key" ON "support_tickets"("tenantId", "ticketNo");

DROP INDEX "log_inventory_movements_movementNo_key";
CREATE UNIQUE INDEX "log_inventory_movements_tenantId_movementNo_key" ON "log_inventory_movements"("tenantId", "movementNo");
