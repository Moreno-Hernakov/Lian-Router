-- Share IP blocks: addresses refused shared access.
--
-- The baseline (0000_baseline.sql) already carries this table for databases
-- created today. This file exists for databases migrated before it, and for
-- the original 0025 shape: it creates the table if missing and widens the key
-- constraint to accept CIDR keys, so `blocked_client_ip_key` can hold either
-- an exact normalized address (`v4:<uint32>` / `v6:<32 hex>`) or a masked
-- range (`v4cidr:<uint32>/<prefix>` / `v6cidr:<32 hex>/<prefix>`).
--
-- Run by hand, once, against the live database. Idempotent.

CREATE TABLE IF NOT EXISTS share_ip_blocks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    blocked_client_ip text NOT NULL,
    blocked_client_ip_key text NOT NULL,
    revoked_child_key_id uuid REFERENCES api_keys(id) ON DELETE SET NULL,
    reason text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    released_at timestamp with time zone,
    release_at timestamp with time zone
);

ALTER TABLE share_ip_blocks DROP CONSTRAINT IF EXISTS share_ip_blocks_ip_key_check;
ALTER TABLE share_ip_blocks ADD CONSTRAINT share_ip_blocks_ip_key_check
    CHECK (blocked_client_ip_key ~ '^(v4:[0-9]{1,10}|v6:[0-9a-f]{32}|v4cidr:[0-9]{1,10}/[0-9]{1,2}|v6cidr:[0-9a-f]{32}/[0-9]{1,3})$');

CREATE UNIQUE INDEX IF NOT EXISTS share_ip_blocks_active_uidx
    ON share_ip_blocks (tenant_id, blocked_client_ip_key)
    WHERE released_at IS NULL;

CREATE INDEX IF NOT EXISTS share_ip_blocks_tenant_created_idx
    ON share_ip_blocks (tenant_id, created_at DESC);
