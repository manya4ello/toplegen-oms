-- FEAT-082 — Saved views for LIST_VIEW pages (design brief §3.1)

CREATE TABLE "user_saved_views" (
  "id"          UUID         NOT NULL DEFAULT gen_random_uuid(),
  "tenantId"    TEXT         NOT NULL,
  "userId"      TEXT         NOT NULL,
  "entityType"  TEXT         NOT NULL,
  "name"        TEXT         NOT NULL,
  "scope"       TEXT         NOT NULL DEFAULT 'private',
  "filters"     JSONB        NOT NULL DEFAULT '{}',
  "sort"        TEXT,
  "position"    INTEGER      NOT NULL DEFAULT 0,
  "isDefault"   BOOLEAN      NOT NULL DEFAULT false,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,

  CONSTRAINT "user_saved_views_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "user_saved_views_tenantId_entityType_idx"
  ON "user_saved_views"("tenantId", "entityType");

CREATE INDEX "user_saved_views_userId_entityType_idx"
  ON "user_saved_views"("userId", "entityType");
