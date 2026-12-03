-- Existing accounts stay unselected; no credential or health state is rewritten.
-- Safe after either the root baseline or the published 0033 Xingchi migration.
ALTER TABLE provider_accounts
  ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;
