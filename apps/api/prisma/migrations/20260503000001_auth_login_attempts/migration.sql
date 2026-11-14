-- FEAT-089: account lockout — track login attempts for brute-force defence

CREATE TABLE "auth_login_attempts" (
  "id"           UUID         NOT NULL DEFAULT gen_random_uuid(),
  "identifier"   TEXT         NOT NULL,
  "userId"       UUID,
  "ip"           TEXT,
  "userAgent"    TEXT,
  "success"      BOOLEAN      NOT NULL,
  "attemptedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "auth_login_attempts_pkey" PRIMARY KEY ("id")
);

-- Used by the lockout window query: latest N attempts for a given identifier.
CREATE INDEX "auth_login_attempts_identifier_attemptedAt_idx"
  ON "auth_login_attempts"("identifier", "attemptedAt" DESC);

-- Used by retention cleanup (DELETE WHERE attemptedAt < now() - INTERVAL '30 days').
CREATE INDEX "auth_login_attempts_attemptedAt_idx"
  ON "auth_login_attempts"("attemptedAt");
