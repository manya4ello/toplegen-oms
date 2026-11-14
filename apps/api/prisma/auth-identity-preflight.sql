-- READ ONLY. Works before the FEAT-058 migration. No login/email/token in output.
-- Expression must stay identical to auth_identity_normalize in migration 20261016040000.
WITH normalized AS (
  SELECT u."tenantId", u.id,
    replace(lower(replace(btrim(identifier,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), U&'\0130', U&'i\0307')), U&'\03C2', U&'\03C3') AS normalized
  FROM auth_users u CROSS JOIN LATERAL (VALUES (u.login), (u.email)) v(identifier)
  WHERE identifier IS NOT NULL
), conflicts AS (
  SELECT "tenantId", array_agg(DISTINCT id ORDER BY id) AS "userIds", count(DISTINCT id) AS "userCount"
  FROM normalized WHERE normalized <> ''
  GROUP BY "tenantId", normalized HAVING count(DISTINCT id) > 1
)
SELECT "tenantId", "userIds", "userCount" FROM conflicts ORDER BY "tenantId", "userIds";
