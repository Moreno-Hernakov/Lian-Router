-- One active child per canonical IP within each share template.
--
-- 2.4.26 (and every install before it) held a unique index on
-- `issued_client_ip_key` alone, so an address that had already enrolled in one
-- template was refused in every other template: the enrollment page reported
-- "already has an active shared API key" for a share it had never joined.
-- Scoping the index to the parent template keeps the per-IP rule where it was
-- meant to apply and lets one address hold a child of each template it is
-- invited to. The constraint name is unchanged so deployed gateways still
-- translate duplicates to HTTP 409.
DROP INDEX IF EXISTS "api_keys_active_shared_ip_uidx";
CREATE UNIQUE INDEX "api_keys_active_shared_ip_uidx"
  ON "api_keys" ("parent_key_id", "issued_client_ip_key")
  WHERE "parent_key_id" IS NOT NULL AND "revoked_at" IS NULL;
