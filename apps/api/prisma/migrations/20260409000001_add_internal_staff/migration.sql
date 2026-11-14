CREATE TABLE IF NOT EXISTS "internal_staff" (
  "id"            TEXT NOT NULL PRIMARY KEY,
  "login"         TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "display_name"  TEXT NOT NULL,
  "role"          TEXT NOT NULL DEFAULT 'staff',
  "is_active"     BOOLEAN NOT NULL DEFAULT true,
  "created_at"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_login_at" TIMESTAMP(3),
  CONSTRAINT "internal_staff_login_key" UNIQUE ("login")
);
