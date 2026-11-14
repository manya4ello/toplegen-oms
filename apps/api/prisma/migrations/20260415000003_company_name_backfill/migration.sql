-- FEAT-018: Mirror legal/display names across each other where one is missing.
-- Where displayName is empty but legalName has value, copy legal -> display.
-- Where legalName is empty but displayName has value, copy display -> legal.
UPDATE "crm_companies"
SET "displayName" = "legalName"
WHERE COALESCE(NULLIF(TRIM("displayName"), ''), '') = ''
  AND COALESCE(NULLIF(TRIM("legalName"), ''), '') <> '';

UPDATE "crm_companies"
SET "legalName" = "displayName"
WHERE COALESCE(NULLIF(TRIM("legalName"), ''), '') = ''
  AND COALESCE(NULLIF(TRIM("displayName"), ''), '') <> '';
