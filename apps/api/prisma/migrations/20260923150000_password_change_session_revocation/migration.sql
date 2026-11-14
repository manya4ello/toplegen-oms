BEGIN;

ALTER TABLE "internal_staff"
  ADD COLUMN "authorization_epoch" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "internal_staff_authorization_epoch_check"
    CHECK ("authorization_epoch" >= 0);

ALTER TABLE "portal_users"
  ADD COLUMN "authorizationEpoch" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "portal_users_authorization_epoch_check"
    CHECK ("authorizationEpoch" >= 0);

COMMIT;
