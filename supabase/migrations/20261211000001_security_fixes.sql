-- Security fixes (11 Dec 2026) — the 10 risks reported 10 Dec 2026.
-- Apply live only AFTER the matching code ships, so the app never depends
-- on a policy the code has not been updated for. Record only; do not
-- re-run blindly. Each section names the risk it fixes.

-- ============ Fix 6: is_enrolled() respects enrolment expiry ============
-- Before: an expired enrolment still counted as enrolled everywhere
-- (lessons, assignments, communities, assessments), because only
-- is_active was checked.
CREATE OR REPLACE FUNCTION is_enrolled(p_course_id UUID)
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM enrolments
    WHERE student_id = auth.uid() AND course_id = p_course_id AND is_active = TRUE
      AND (expires_at IS NULL OR expires_at > now())
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE;

-- ============ Fix 1: lessons readable only when published ============
-- Before: lessons_preview_public let any enrolled student SELECT every
-- lesson row of a course, including video_youtube_id, including
-- unpublished lessons — bypassing the /api/video/token gate entirely.
-- After: preview lessons and enrolled-student reads both require the
-- lesson to be published. Admins are unaffected.
DROP POLICY IF EXISTS "lessons_preview_public" ON lessons;
CREATE POLICY "lessons_preview_public" ON lessons FOR SELECT USING (
  (is_preview = TRUE AND is_published = TRUE)
  OR is_admin()
  OR (is_enrolled(course_id) AND is_published = TRUE)
);

-- ============ Fix 2: drop options_enrolled_read (answer key leak) ============
-- Before: any enrolled student could SELECT question_options, which has
-- an is_correct column — the full answer key, through the API.
-- The take UI already reads questions through the SECURITY DEFINER
-- function get_assessment_questions() (no is_correct), and grading
-- already uses the admin client, so nothing in the app depends on
-- this policy. Dropping it is H4 step 2, done.
DROP POLICY IF EXISTS "options_enrolled_read" ON question_options;

-- ============ Fix 3: students can no longer write attempt/answer rows ============
-- Before: attempts_own_insert / attempts_own_update let a student write
-- their own assessment_attempts rows with any score / passed value, and
-- answers_own_insert let them write answer rows. checkEligibility
-- trusts passed = true, so a forged row led to certificate eligibility.
-- After: attempts and answers are written server-side only, through the
-- service role inside src/actions/assessment.ts (which verifies
-- ownership itself). The SELECT policies stay: students still read
-- their own attempts and answers on the results page.
DROP POLICY IF EXISTS "attempts_own_insert" ON assessment_attempts;
DROP POLICY IF EXISTS "attempts_own_update" ON assessment_attempts;
DROP POLICY IF EXISTS "answers_own_insert" ON attempt_answers;

-- ============ Fix 4: atomic discount-use increment ============
-- Before: incrementDiscountCodeUse was read-then-write (SELECT
-- used_count, then UPDATE +1) and swallowed failures, so two
-- simultaneous checkouts could both consume a single-use code.
-- After: one atomic UPDATE that only succeeds while the code still has
-- uses left. The caller fails the checkout closed when it returns
-- false. Executable by the service role only.
CREATE OR REPLACE FUNCTION public.increment_discount_use(p_code_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE rows_updated integer;
BEGIN
  UPDATE public.discount_codes
  SET used_count = used_count + 1, updated_at = now()
  WHERE id = p_code_id AND (max_uses IS NULL OR used_count < max_uses);
  GET DIAGNOSTICS rows_updated = ROW_COUNT;
  RETURN rows_updated = 1;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.increment_discount_use(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.increment_discount_use(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_discount_use(uuid) TO service_role;

-- ============ Fix 5: rate-limit event table ============
-- Backs src/lib/rate-limit.ts, used by discount validation and payment
-- initiation. No policies for anon/authenticated: only the service role
-- (server actions) reads and writes this table.
CREATE TABLE IF NOT EXISTS public.rate_limit_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS rate_limit_events_key_created_idx
  ON public.rate_limit_events (key, created_at);
ALTER TABLE public.rate_limit_events ENABLE ROW LEVEL SECURITY;

-- ============ Fix 9: payment audit log ============
-- Append-only record of payment events (initiated, verified, failed,
-- webhook received / signature failed / mismatch / fulfilled). RLS:
-- admins may read; nobody except the service role may write, so a
-- student can never alter the trail of their own payment.
CREATE TABLE IF NOT EXISTS public.payment_audit_log (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  payment_id UUID REFERENCES public.payments(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  provider TEXT,
  reference TEXT,
  amount_minor BIGINT,
  currency TEXT,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payment_audit_log_created_idx
  ON public.payment_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS payment_audit_log_reference_idx
  ON public.payment_audit_log (reference);
ALTER TABLE public.payment_audit_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "payment_audit_log_admin_read" ON public.payment_audit_log;
CREATE POLICY "payment_audit_log_admin_read" ON public.payment_audit_log
  FOR SELECT USING (is_admin());
