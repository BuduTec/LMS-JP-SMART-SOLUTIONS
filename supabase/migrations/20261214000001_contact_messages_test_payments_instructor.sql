-- Fix-all 14 Dec 2026: real contact form, test-payment flag, Jesse course assignment.
-- Apply BEFORE deploying the matching code (contact insert + payments.is_test).

CREATE TABLE IF NOT EXISTS public.contact_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 320),
  phone TEXT CHECK (phone IS NULL OR char_length(phone) <= 40),
  course_interest TEXT CHECK (course_interest IS NULL OR char_length(course_interest) <= 160),
  message TEXT NOT NULL CHECK (char_length(message) BETWEEN 10 AND 5000),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','replied','archived')),
  email_status TEXT NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending','sent','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_contact_messages_created ON public.contact_messages(created_at DESC);
DROP TRIGGER IF EXISTS trg_contact_messages_updated ON public.contact_messages;
CREATE TRIGGER trg_contact_messages_updated BEFORE UPDATE ON public.contact_messages
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
-- No anon/authenticated insert policy: only the server action (service role,
-- after validation + rate limiting) writes. Admins may read/manage.
DROP POLICY IF EXISTS "contact_messages_admin_all" ON public.contact_messages;
CREATE POLICY "contact_messages_admin_all" ON public.contact_messages
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT FALSE;
-- All checkouts before 14 Dec 2026 used Paystack TEST keys (live keys not yet
-- installed; verified 13 Dec). Mark only that bounded set, delete nothing.
UPDATE public.payments SET is_test = TRUE
WHERE created_at < TIMESTAMPTZ '2026-12-14 00:00:00+01'
   OR COALESCE(metadata->>'is_test','') = 'true';
CREATE INDEX IF NOT EXISTS idx_payments_is_test_status ON public.payments(is_test,status);

-- Assign every course to Jesse Ekwe's verified super_admin profile so the
-- Instructor Hub / assessments list them. No-op if that profile is absent.
-- Public instructor_name is deliberately left untouched.
UPDATE public.courses c
SET instructor_id = p.id
FROM public.profiles p
WHERE lower(p.email) = 'jpsmartsolutions.ltd@gmail.com'
  AND p.role IN ('super_admin','admin','instructor')
  AND c.instructor_id IS DISTINCT FROM p.id;
