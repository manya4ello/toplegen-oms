-- Service accounts: a third principal type for external systems. It has no
-- password and no sign-in; only an API token issued by an administrator.
ALTER TABLE "auth_users" DROP CONSTRAINT "auth_users_principal_type_check";
ALTER TABLE "auth_users"
  ADD CONSTRAINT "auth_users_principal_type_check"
  CHECK ("principalType" IN ('human', 'ai', 'service'));
ALTER TABLE "auth_users"
  ADD CONSTRAINT "auth_users_service_has_no_password"
  CHECK ("principalType" <> 'service' OR "passwordHash" IS NULL);

-- A service account sees amounts only on sent revisions and on drafts it created:
-- a draft priced by the engine without a markup rule carries the purchase price.
ALTER TABLE "sales_quotations" ADD COLUMN "createdByServiceUserId" UUID;

-- Phone lookup. Stored values stay as people typed them; this expression is the
-- matching form, so nothing is rewritten and no second column can go stale.
-- Must match phoneDigits() in src/companies/phone-lookup.ts.
CREATE FUNCTION crm_phone_digits(value TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN length(d) BETWEEN 8 AND 15 THEN d END
  FROM (SELECT regexp_replace(regexp_replace(value, '[^0-9]', '', 'g'), '^00', '') AS d) s;
$$;

CREATE INDEX "crm_contacts_phone_digits_idx" ON "crm_contacts" (crm_phone_digits("phone"));
CREATE INDEX "crm_contacts_mobile_digits_idx" ON "crm_contacts" (crm_phone_digits("mobile"));
CREATE INDEX "crm_company_channels_whatsapp_digits_idx" ON "crm_company_channels" (crm_phone_digits("externalId"))
  WHERE "platform" = 'whatsapp';
