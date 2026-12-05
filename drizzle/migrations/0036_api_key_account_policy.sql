-- Preserve legacy unrestricted policy; vendor metadata is verified by explicit control-plane actions.
ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS vendor_key_id text;
ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS vendor_group_id text;
ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS vendor_group_name text;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS provider_account_allowlist jsonb;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS primary_vendor_session_id uuid;
