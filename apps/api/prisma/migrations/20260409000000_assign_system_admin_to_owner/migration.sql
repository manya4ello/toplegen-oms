-- Assign system_admin role to the platform owner account (buyer@northwind.example).
-- rolesJson is a JSONB array of role strings.
-- This is idempotent: does nothing if the user is not found or the role is already assigned.

UPDATE auth_users
SET "rolesJson" = COALESCE("rolesJson", '[]'::jsonb) || '["system_admin"]'::jsonb
WHERE login = 'buyer@northwind.example'
  AND NOT ("rolesJson" @> '["system_admin"]'::jsonb);
