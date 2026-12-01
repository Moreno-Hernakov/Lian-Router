-- Per-account model catalog and per-account system prompt.
--
-- A vendor can sell several API keys under one login, each belonging to a
-- group that serves a different model set (`/v1/models` answers per key). The
-- provider-level `models` table stays the union — `/v1/models` keeps its
-- contract — and this column records which slice one credential actually
-- serves, so routing can skip an account for a model it cannot answer.
--
-- `model_catalog` items are `{ modelId, endpointPath, wireFamily, syncedAt }`.
-- The default empty array means "never synced": such an account stays
-- eligible for every provider model, which is the pre-migration behavior.
--
-- `system_prompt` overrides the provider-level prompt for this account only.
-- xingchi's Claude group answers only when the request's system prompt
-- identifies as the Claude Code client, and its OpenAI group must not receive
-- that text.
--
-- Idempotent: safe to run more than once.
ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS model_catalog jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS system_prompt text;
