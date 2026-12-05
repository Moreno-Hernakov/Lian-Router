-- Promote an existing Xingchi provider row to the bundled identity, in place.
--
-- 2.4.22 shipped Xingchi as a bundled provider, but the branch carrying it was
-- never merged, so 2.4.23 (and every install made from it) has the adapter and
-- the migrations but no catalog row: the provider never appears on a fresh
-- install. Re-bundling it in the metadata table makes `seedBundledProviders`
-- materialize the row — except on an install where the operator already created
-- `xingchi` by hand as a custom provider. That row keeps its own `base_url`,
-- which makes `registerByokProviders` throw at boot ("BYOK provider ID collides
-- with a built-in"), so it has to be reconciled here before the seed runs.
--
-- What this changes: the parent row only — scope, base URL, wire default and
-- the account requirement. What it never touches: provider_accounts (and their
-- credentials, health, catalogs, prompts), models, tenant_disabled_models, or
-- provider_routing_settings. A global provider does not make its accounts
-- global; tenant-owned accounts stay owned by their tenant.
--
-- Three states fail instead of being silently rewritten, each naming what to do:
--   * a case-variant legacy ID (`Xingchi`), which would collide once the ID is
--     reserved for the bundle;
--   * a base URL that is not the vendor's, which would be redirected to the
--     official endpoint by clearing it — a routing change, not a migration;
--   * a tenant-owned parent whose accounts or routing settings have a NULL
--     tenant, because clearing the parent's tenant would turn those private
--     rows global.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM providers
    WHERE lower(btrim(id)) = 'xingchi' AND id <> 'xingchi'
  ) THEN
    RAISE EXCEPTION 'Cannot promote a case-variant Xingchi provider ID'
      USING HINT = 'Rename the legacy provider to a non-reserved custom slug (for example xingchi-proxy), preserving its accounts and models, then rerun migrations. The bundled ID is exactly xingchi.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM providers
    WHERE id = 'xingchi'
      AND base_url IS NOT NULL
      AND rtrim(base_url, '/') NOT IN (
        'https://api.xingchiapi.com',
        'https://api.xingchiapi.com/v1'
      )
  ) THEN
    RAISE EXCEPTION 'Cannot promote a Xingchi provider that points at a different base URL'
      USING HINT = 'The bundled provider dispatches to https://api.xingchiapi.com. Rename the custom row to a non-reserved slug to keep it as a separate endpoint, or set its base URL to the vendor origin and rerun migrations.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM providers
    WHERE id = 'xingchi' AND tenant_id IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM provider_accounts
          WHERE provider_id = 'xingchi' AND tenant_id IS NULL
        )
        OR EXISTS (
          SELECT 1 FROM provider_routing_settings
          WHERE provider_id = 'xingchi' AND tenant_id IS NULL
        )
      )
  ) THEN
    RAISE EXCEPTION 'Cannot promote Xingchi while private child rows inherit the provider tenant'
      USING HINT = 'Set an explicit tenant_id on the NULL-tenant provider_accounts and provider_routing_settings rows of the xingchi provider (they currently inherit the parent), or rename the provider to a non-reserved slug, then rerun migrations.';
  END IF;

  -- The base URL is cleared, not rewritten: the bundled adapter resolves its own
  -- origin and the catalog projection strips a base path that an endpoint
  -- already repeats. Leaving `/v1` here would leave every model row on
  -- `/responses` and dispatch it at the origin root, which 404s.
  --
  -- The same reason retires the two compatibility keys that are *relative to the
  -- old base*: `endpoint_paths_by_wire_family` and `model_wire_families` were
  -- written against whatever base the custom row had, and after the base is
  -- cleared they point one segment too shallow. Everything else survives —
  -- `iconUrl`, `userAgent`, `cli_identity`, `extra_headers` — because it either
  -- does not affect routing or is the operator's own upstream configuration,
  -- and dropping it silently would be a bigger change than this migration has
  -- any right to make.
  UPDATE providers
  SET tenant_id = NULL,
      base_url = NULL,
      wire_family_default = 'responses',
      requires_account = true,
      compatibility_profile = CASE
        WHEN compatibility_profile IS NULL OR jsonb_typeof(compatibility_profile) <> 'object'
          THEN compatibility_profile
        ELSE compatibility_profile - 'endpoint_paths_by_wire_family' - 'model_wire_families'
      END
  WHERE id = 'xingchi';
END;
$$;
