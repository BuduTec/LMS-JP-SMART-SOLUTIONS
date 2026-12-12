-- ============================================================
-- Academy 2.0 — Transactional email delivery log & idempotency (Batch 6)
-- Note on migration numbering: 20261212000002 is RLS hardening and
-- 20261212000003 is assessment_attempts_one_in_progress on main;
-- 20261212000004 is the next unused timestamp.
-- ============================================================
-- Why a dedicated table instead of reusing notifications:
--   1. public.notifications drives the student-visible Notification Centre UI;
--      inserting dedup markers there for emails without an in-app bell item
--      (e.g. welcome email, non-passing quiz result) would clutter the UI.
--   2. Email delivery needs its own status ('pending' -> 'sent' | 'failed')
--      and provider_id so concurrent webhook/verify races dedup cleanly while
--      transient send failures remain retryable and observable.

CREATE TABLE IF NOT EXISTS public.email_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key TEXT NOT NULL UNIQUE,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  template TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  provider_id TEXT,
  error_message TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_user
  ON public.email_deliveries (user_id);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_status_created
  ON public.email_deliveries (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_email_deliveries_updated ON public.email_deliveries;
CREATE TRIGGER trg_email_deliveries_updated
  BEFORE UPDATE ON public.email_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

ALTER TABLE public.email_deliveries ENABLE ROW LEVEL SECURITY;

-- Service role writes exclusively; admins may inspect delivery status.
DROP POLICY IF EXISTS "email_deliveries_admin_read" ON public.email_deliveries;
CREATE POLICY "email_deliveries_admin_read"
  ON public.email_deliveries
  FOR SELECT
  USING (public.is_admin());
