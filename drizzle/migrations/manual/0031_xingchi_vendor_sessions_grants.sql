-- Hand-run ACL repair for databases where 0035_xingchi_vendor_sessions.sql was applied by postgres.
-- Idempotent and intentionally not part of the automatic migration ledger.
-- Run as the database owner/administrator; the runtime role is deployment-specific.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lianrouter_service') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.xingchi_vendor_sessions TO lianrouter_service';
  END IF;
END $$;
