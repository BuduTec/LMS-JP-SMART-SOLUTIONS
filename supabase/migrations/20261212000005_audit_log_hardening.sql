-- Batch 8: Audit-log hardening
-- Adds structured actor/outcome/request metadata columns, query indexes,
-- read-only admin RLS for authenticated callers, privilege revocations so
-- only service_role can insert, and an append-only BEFORE UPDATE/DELETE trigger.
--
-- Verified against existing migrations:
--   * public.audit_logs created in 20261102000001_create_core_schema.sql (lines 348-357)
--   * public.is_admin() created in 20261102000002_enable_rls_and_policies.sql (lines 33-38)
--   * Policy "audit_admin_only" created in 20261102000002_enable_rls_and_policies.sql (lines 258-259)

ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS actor_role TEXT,
  ADD COLUMN IF NOT EXISTS outcome TEXT NOT NULL DEFAULT 'success',
  ADD COLUMN IF NOT EXISTS request_id TEXT,
  ADD COLUMN IF NOT EXISTS user_agent TEXT;

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_outcome_check;

ALTER TABLE public.audit_logs
  ADD CONSTRAINT audit_logs_outcome_check
  CHECK (outcome IN ('success', 'failure', 'denied'));

-- Indexes for filtered audit viewer queries (action+date, resource, outcome+date)
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
  ON public.audit_logs (action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_resource
  ON public.audit_logs (resource_type, resource_id);

CREATE INDEX IF NOT EXISTS idx_audit_logs_outcome_created
  ON public.audit_logs (outcome, created_at DESC);

-- Replace overly broad FOR ALL policy "audit_admin_only" (20261102000002:258-259)
-- with admin SELECT only. Inserts go exclusively through service_role.
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_admin_only" ON public.audit_logs;
DROP POLICY IF EXISTS "audit_logs_admin_select" ON public.audit_logs;

CREATE POLICY "audit_logs_admin_select"
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- Enforce write lockdown at SQL privilege level as well as RLS
REVOKE ALL ON public.audit_logs FROM PUBLIC;
REVOKE ALL ON public.audit_logs FROM anon;
REVOKE ALL ON public.audit_logs FROM authenticated;
GRANT SELECT ON public.audit_logs TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.audit_logs FROM service_role;

-- Append-only enforcement: block UPDATE and DELETE even for service_role.
-- Sole exception: the FK ON DELETE SET NULL anonymisation when a profile is
-- hard-deleted (user_id -> NULL, every other column unchanged), so account
-- deletion is not blocked by historical audit rows.
CREATE OR REPLACE FUNCTION public.prevent_audit_logs_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.user_id IS NOT NULL
     AND NEW.user_id IS NULL
     AND NEW.id = OLD.id
     AND NEW.action = OLD.action
     AND NEW.actor_role IS NOT DISTINCT FROM OLD.actor_role
     AND NEW.outcome = OLD.outcome
     AND NEW.resource_type IS NOT DISTINCT FROM OLD.resource_type
     AND NEW.resource_id IS NOT DISTINCT FROM OLD.resource_id
     AND NEW.details IS NOT DISTINCT FROM OLD.details
     AND NEW.ip_address IS NOT DISTINCT FROM OLD.ip_address
     AND NEW.request_id IS NOT DISTINCT FROM OLD.request_id
     AND NEW.user_agent IS NOT DISTINCT FROM OLD.user_agent
     AND NEW.created_at = OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only: % is prohibited', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_logs_mutation();
