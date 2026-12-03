ALTER TABLE provider_accounts
  ADD COLUMN IF NOT EXISTS vendor_session_id uuid;

CREATE TABLE IF NOT EXISTS xingchi_vendor_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL,
  access_ciphertext bytea NOT NULL,
  refresh_ciphertext bytea,
  access_expires_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS xingchi_vendor_sessions_tenant_email_uidx
  ON xingchi_vendor_sessions (tenant_id, email);

DO $$ BEGIN
  ALTER TABLE provider_accounts
    ADD CONSTRAINT provider_accounts_vendor_session_fk
    FOREIGN KEY (vendor_session_id) REFERENCES xingchi_vendor_sessions(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
