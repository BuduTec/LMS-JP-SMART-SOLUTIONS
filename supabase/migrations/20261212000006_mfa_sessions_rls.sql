-- Batch 9b: MFA assurance helper + app-session registry (12 Dec 2026).
--
-- What this migration does:
--   1. public.is_aal2() — true when the caller's Supabase JWT carries
--      aal = 'aal2' (a TOTP factor was verified this session).
--   2. public.app_sessions — server-side registry backing the signed
--      jp_app_session cookie (src/lib/app-sessions.ts). Only the
--      SHA-256 hex hash of the opaque session id is stored, never
--      the id itself, so a database leak does not leak live sessions.
--
-- What it deliberately does NOT do:
--   * It adds no RESTRICTIVE aal2 policy to any existing table.
--     A restrictive policy is ANDed with every permissive policy, so
--     adding one before every staff account has enrolled a TOTP
--     factor would instantly lock unenrolled admins/instructors out
--     of that table (including, worst case, the tables needed to
--     fix the lockout). Enrolment is enforced at the app layer first
--     (MFA_REQUIRED_ROLES in src/lib/security.ts); restrictive RLS
--     is a later, separate migration once enrolment is proven —
--     see the commented template at the bottom and
--     docs/security-batch9b-operations.md, "Restrictive aal2 RLS".
--   * It does not touch any existing policy, so applying it cannot
--     break current access. Safe to apply before the matching code
--     deploys and before anyone enrols in MFA.
--
-- Column names match src/lib/app-sessions.ts exactly (id_hash,
-- user_id, role, remember_me, ip_address, user_agent, expires_at,
-- last_seen_at, revoked_at). Idempotent: safe to re-run.

-- ============================================================
-- 1. MFA assurance helper
-- ============================================================
-- auth.jwt() returns the claims of the JWT presented with the
-- request; Supabase sets 'aal' to 'aal1' (password only) or 'aal2'
-- (password + verified second factor). Requests with no JWT (anon,
-- direct SQL) get NULL claims and therefore false. service_role
-- bypasses RLS entirely, so it never depends on this function.
-- SECURITY INVOKER (the default) is correct: the function only
-- reads the caller's own claims, no table access needed.
CREATE OR REPLACE FUNCTION public.is_aal2()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2';
$$;

COMMENT ON FUNCTION public.is_aal2() IS
  'True when the request JWT is aal2 (MFA verified this session). '
  'For future RESTRICTIVE policies; not yet referenced by any policy. '
  'See docs/security-batch9b-operations.md before wiring it in.';

-- Policies evaluate as the querying role, so authenticated (and anon,
-- harmlessly — it returns false without a JWT) need EXECUTE.
GRANT EXECUTE ON FUNCTION public.is_aal2() TO anon, authenticated, service_role;

-- ============================================================
-- 2. App-session registry
-- ============================================================
CREATE TABLE IF NOT EXISTS public.app_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- SHA-256 hex (64 lowercase hex chars) of the opaque cookie sid.
  id_hash       text NOT NULL UNIQUE
                CHECK (id_hash ~ '^[a-f0-9]{64}$'),
  user_id       uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- Role snapshot at sign-in (matches public.user_role values).
  -- Authorisation must always re-read profiles.role; this column is
  -- for session listing/audit and idle-timeout selection only.
  role          text NOT NULL
                CHECK (role IN ('student', 'instructor', 'admin', 'super_admin')),
  user_agent    text CHECK (user_agent IS NULL OR char_length(user_agent) <= 500),
  -- inet rejects spoofed/garbage x-forwarded-for values at insert;
  -- the app logs and continues if this insert fails, so a bad IP
  -- can never block sign-in (it only loses the registry row).
  ip_address    inet,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  remember_me   boolean NOT NULL DEFAULT false,
  CHECK (expires_at > created_at),
  CHECK (last_seen_at >= created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

COMMENT ON TABLE public.app_sessions IS
  'Registry of signed app sessions (jp_app_session cookie). Stores '
  'SHA-256(id) only. Written exclusively by service_role from '
  'src/lib/app-sessions.ts; users may read their own rows. A row '
  'with revoked_at set, or past expires_at, must be rejected even '
  'if the cookie signature is valid.';
COMMENT ON COLUMN public.app_sessions.id_hash IS
  'SHA-256 hex of the opaque session id in the cookie. Never store the raw id.';
COMMENT ON COLUMN public.app_sessions.role IS
  'Role at sign-in, for audit/idle policy only. Re-read profiles.role for authorisation.';

-- "My sessions" listing and per-user revocation sweeps.
CREATE INDEX IF NOT EXISTS idx_app_sessions_user_created
  ON public.app_sessions (user_id, created_at DESC);

-- Active-session lookups per user (revoke-all, concurrent-session
-- checks) without scanning revoked history.
CREATE INDEX IF NOT EXISTS idx_app_sessions_user_active
  ON public.app_sessions (user_id, expires_at)
  WHERE revoked_at IS NULL;

-- Expiry cleanup job (delete rows well past expires_at).
CREATE INDEX IF NOT EXISTS idx_app_sessions_expires
  ON public.app_sessions (expires_at)
  WHERE revoked_at IS NULL;

-- ============================================================
-- 3. RLS + privileges
-- ============================================================
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;

-- Users may see their own sessions (device list). id_hash is a hash,
-- not a credential, so exposing it to its owner is safe. There are
-- intentionally NO insert/update/delete policies for authenticated:
-- only service_role (which bypasses RLS) writes this table, so a
-- user cannot forge, extend or un-revoke a session via the API.
DROP POLICY IF EXISTS "app_sessions_select_own" ON public.app_sessions;
CREATE POLICY "app_sessions_select_own"
  ON public.app_sessions
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- Lock privileges down to match the policies (RLS alone is not the
-- only line of defence; cf. audit_logs in 20261212000005).
REVOKE ALL ON public.app_sessions FROM PUBLIC;
REVOKE ALL ON public.app_sessions FROM anon;
REVOKE ALL ON public.app_sessions FROM authenticated;
GRANT SELECT ON public.app_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.app_sessions TO service_role;

-- ============================================================
-- 4. NOT YET: restrictive aal2 policies (template only)
-- ============================================================
-- Apply in a SEPARATE migration, table by table, only after ALL of:
--   a. every admin/super_admin/instructor account has a verified
--      TOTP factor (check auth.mfa_factors, status = 'verified');
--   b. MFA_REQUIRED_ROLES enforcement has run in production long
--      enough that staff sign-ins routinely reach aal2;
--   c. a break-glass path exists (second super_admin enrolled;
--      docs/security-batch9b-operations.md, "MFA recovery").
-- Start with audit_logs (read-only, admin-only, low blast radius),
-- watch for denials, then consider payments/profiles/enrolments.
-- Never put one on profiles before testing: is_admin() reads
-- profiles, so an aal1 admin could lose the very access needed to
-- diagnose the lockout.
--
-- CREATE POLICY "audit_logs_require_aal2"
--   ON public.audit_logs
--   AS RESTRICTIVE
--   FOR SELECT
--   TO authenticated
--   USING (public.is_aal2());
--
-- Rollback for that future policy is a single DROP POLICY; the
-- permissive policies underneath are untouched either way.
