-- Item 5 (16 Dec 2026): contact inbox, bulk actions, email broadcast
-- (draft + test only), assignments grading.
-- Apply BEFORE deploying the matching code. Idempotent / re-runnable.
-- Verified against main (PR #58, 5df62fc) schema in repo migrations:
--   contact_messages (20261214000001): id,name,email,phone,course_interest,
--     message,status(new/read/replied/archived),email_status,created/updated
--   notification_preferences (20261204000003): user_id,notify_on_reply,
--     notify_on_announcement,created/updated; own-row RLS + admin read
--   assignments / assignment_submissions (20261102000001):
--     assignments(id,course_id,lesson_id,title,description,deadline,
--       max_marks,allowed_file_types,max_file_size_mb,is_published,created_at)
--     assignment_submissions(id,assignment_id,student_id,file_url,notes,
--       status submitted/reviewed/approved/revision_requested,marks_awarded,
--       feedback,submitted_at,reviewed_at,reviewed_by, UNIQUE(assignment,student))
--   profiles / enrolments / courses.status (draft/coming_soon/published/archived)
-- No live broadcast send is enabled by this migration or the code.

-- 1. Contact inbox: assignment, internal note, stored reply trail.
ALTER TABLE public.contact_messages
  ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS internal_note TEXT
    CHECK (internal_note IS NULL OR char_length(internal_note) <= 2000),
  ADD COLUMN IF NOT EXISTS reply_body TEXT
    CHECK (reply_body IS NULL OR char_length(reply_body) <= 5000),
  ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS replied_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_contact_messages_status_created
  ON public.contact_messages(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contact_messages_assigned
  ON public.contact_messages(assigned_to) WHERE assigned_to IS NOT NULL;
-- contact_messages_admin_all is replaced with admin SELECT-only in §6a; app writes use the
-- service role after requireRole + MFA/step-up checks in the server action.

-- 2. Broadcast opt-in: explicit, default OFF. Nobody is opted in by this
--    migration; existing students stay out until they tick the box in
--    Notification Preferences. Token is for a future one-click unsubscribe
--    endpoint, which must exist before any live send is approved.
ALTER TABLE public.notification_preferences
  ADD COLUMN IF NOT EXISTS email_broadcast_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_broadcast_opted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_unsubscribe_token UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_prefs_unsubscribe_token
  ON public.notification_preferences(email_unsubscribe_token);
CREATE INDEX IF NOT EXISTS idx_notification_prefs_broadcast_opt_in
  ON public.notification_preferences(user_id) WHERE email_broadcast_opt_in IS TRUE;

-- 3. Broadcast drafts + test-send log. Status has no path the current code
--    can move to 'sent': live sending is blocked in the server action until
--    opt-in proof, unsubscribe endpoint, provider limits and founder
--    approval are in place.
CREATE TABLE IF NOT EXISTS public.email_broadcasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 160),
  body_text TEXT NOT NULL CHECK (char_length(body_text) BETWEEN 10 AND 10000),
  segment_type TEXT NOT NULL DEFAULT 'opted_in_all'
    CHECK (segment_type IN ('opted_in_all', 'course_enrolled')),
  segment_course_id UUID REFERENCES public.courses(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'test_sent', 'queued', 'sent', 'cancelled')),
  recipient_count INTEGER NOT NULL DEFAULT 0 CHECK (recipient_count >= 0),
  test_recipient TEXT,
  test_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (segment_type <> 'course_enrolled' OR segment_course_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_email_broadcasts_created
  ON public.email_broadcasts(created_at DESC);
DROP TRIGGER IF EXISTS trg_email_broadcasts_updated ON public.email_broadcasts;
CREATE TRIGGER trg_email_broadcasts_updated BEFORE UPDATE ON public.email_broadcasts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
ALTER TABLE public.email_broadcasts ENABLE ROW LEVEL SECURITY;
-- Admins may inspect; only the service role (server actions) writes.
DROP POLICY IF EXISTS "email_broadcasts_admin_read" ON public.email_broadcasts;
CREATE POLICY "email_broadcasts_admin_read" ON public.email_broadcasts
  FOR SELECT USING (public.is_admin());

-- 4. Assignments grading: queue indexes + non-negative marks guard.
--    NOT VALID so pre-existing rows (if any) cannot abort the migration;
--    new/updated rows are still checked. Validate later once data is clean:
--    ALTER TABLE public.assignment_submissions
--      VALIDATE CONSTRAINT assignment_submissions_marks_nonnegative;
CREATE INDEX IF NOT EXISTS idx_assignment_submissions_status_submitted
  ON public.assignment_submissions(status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_assignment_submissions_assignment
  ON public.assignment_submissions(assignment_id);
CREATE INDEX IF NOT EXISTS idx_assignments_course
  ON public.assignments(course_id, created_at DESC);
DO $$ BEGIN
  ALTER TABLE public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_marks_nonnegative
    CHECK (marks_awarded IS NULL OR marks_awarded >= 0) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 5. CSV import dedupe lookups (profiles.email has no unique index; this is
--    a plain lookup index, deliberately NOT unique until duplicates are
--    audited -- see Admin Ops residuals).
CREATE INDEX IF NOT EXISTS idx_profiles_email_lower
  ON public.profiles(lower(email));

-- =============================================================================
-- 6. Adversarial-debug tightening (16 Dec 2026, pre-apply): RLS must not let
--    direct PostgREST bypass the server-action guardrails above.
--    Live-drift notes: courses.status is the publication flag live (values
--    draft/coming_soon/published/archived; courses has NO is_published —
--    assignments.is_published below is a different, real column);
--    profiles.role is TEXT live (not the repo user_role enum), so every
--    role comparison here is a plain text comparison; lesson_progress is
--    not referenced at all (its live PK is student_id+lesson_id, no id).
-- =============================================================================

-- 6a. Contact inbox: contact_messages_admin_all (20261214000001) was FOR ALL,
--     so any admin session could read/update/DELETE messages and erase the
--     reply trail via PostgREST, bypassing step-up, rate limits and audit.
--     App reads/writes all use the service role after requireRole; admins
--     keep direct SELECT only.
DROP POLICY IF EXISTS "contact_messages_admin_all" ON public.contact_messages;
DROP POLICY IF EXISTS "contact_messages_admin_select" ON public.contact_messages;
CREATE POLICY "contact_messages_admin_select" ON public.contact_messages
  FOR SELECT TO authenticated USING (public.is_admin());

-- 6b. Broadcast opt-in proof: the own-row UPDATE policy would let a student
--     rewrite email_broadcast_opted_at (backdate consent proof) or rotate
--     email_unsubscribe_token via PostgREST, and the own-row SELECT policy
--     ORed is_admin(), exposing every student's unsubscribe token to any
--     admin session. Select is own-row only now; a trigger owns the token
--     and the opted_at timestamp (set on opt-in transition, preserved on
--     opt-out as consent history; segment membership follows the boolean).
DROP POLICY IF EXISTS notification_prefs_own ON public.notification_preferences;
CREATE POLICY notification_prefs_own ON public.notification_preferences
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE OR REPLACE FUNCTION public.protect_broadcast_opt_in_proof()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.email_unsubscribe_token := gen_random_uuid(); -- never client-chosen
    NEW.email_broadcast_opted_at := CASE WHEN NEW.email_broadcast_opt_in THEN now() ELSE NULL END;
  ELSE
    NEW.email_unsubscribe_token := OLD.email_unsubscribe_token;
    IF NEW.email_broadcast_opt_in AND NOT OLD.email_broadcast_opt_in THEN
      NEW.email_broadcast_opted_at := now();
    ELSE
      NEW.email_broadcast_opted_at := OLD.email_broadcast_opted_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notification_prefs_opt_in_proof ON public.notification_preferences;
CREATE TRIGGER trg_notification_prefs_opt_in_proof
  BEFORE INSERT OR UPDATE ON public.notification_preferences
  FOR EACH ROW EXECUTE FUNCTION public.protect_broadcast_opt_in_proof();

-- 6c. Assignments/submissions: prior policies (20261102000002 as scoped by
--     20261216000001 §6a) still allowed direct-PostgREST writes that bypass
--     Item 5 grading guardrails — instructor/admin FOR ALL on assignments
--     (publish while assignments_enabled=false, raise max_marks after
--     submissions, delete), instructor UPDATE on submissions (any column:
--     marks/status/student_id/reviewed_by, no CAS/feedback/audit/notify),
--     enrolled students SELECTing unpublished assignments, and students
--     INSERTing their own submission pre-graded (status/marks/reviewed_by
--     unchecked). App writes are service-role only; direct access is now
--     read-scoped, plus a constrained student insert for a future
--     submission screen.
DROP POLICY IF EXISTS "assignments_admin_write" ON public.assignments;
DROP POLICY IF EXISTS "assignments_admin_all" ON public.assignments;
DROP POLICY IF EXISTS "assignments_instructor_own" ON public.assignments;
DROP POLICY IF EXISTS "assignments_enrolled" ON public.assignments;
DROP POLICY IF EXISTS "assignments_select_scoped" ON public.assignments;
CREATE POLICY "assignments_select_scoped" ON public.assignments
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (is_published = true AND public.is_enrolled(course_id))
    OR (public.is_instructor_or_admin() AND EXISTS (
          SELECT 1 FROM public.courses c
          WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  );
DROP POLICY IF EXISTS "submissions_admin_write" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_admin_all" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_instructor_own" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_instructor_grade" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_own" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_select_scoped" ON public.assignment_submissions;
CREATE POLICY "submissions_select_scoped" ON public.assignment_submissions
  FOR SELECT TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_admin()
    OR (public.is_instructor_or_admin() AND EXISTS (
          SELECT 1 FROM public.assignments a
          JOIN public.courses c ON c.id = a.course_id
          WHERE a.id = assignment_id AND c.instructor_id = auth.uid()))
  );
DROP POLICY IF EXISTS "submissions_own_insert" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_student_insert" ON public.assignment_submissions;
CREATE POLICY "submissions_student_insert" ON public.assignment_submissions
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND status = 'submitted'
    AND marks_awarded IS NULL
    AND feedback IS NULL
    AND reviewed_at IS NULL
    AND reviewed_by IS NULL
    AND EXISTS (SELECT 1 FROM public.profiles p
                WHERE p.id = auth.uid() AND p.is_active IS TRUE)
    AND EXISTS (SELECT 1 FROM public.assignments a
                WHERE a.id = assignment_id
                  AND a.is_published = true
                  AND public.is_enrolled(a.course_id))
  );

-- 6d. Broadcast drafts: segment_course_id was ON DELETE SET NULL while a
--     CHECK requires it non-null for course segments, so deleting a course
--     referenced by a draft would fail with a CHECK violation. Cascade the
--     draft instead. Also scope the read policy to authenticated and keep
--     anon out at privilege level too.
ALTER TABLE public.email_broadcasts
  DROP CONSTRAINT IF EXISTS email_broadcasts_segment_course_id_fkey;
ALTER TABLE public.email_broadcasts
  ADD CONSTRAINT email_broadcasts_segment_course_id_fkey
  FOREIGN KEY (segment_course_id) REFERENCES public.courses(id) ON DELETE CASCADE;
DROP POLICY IF EXISTS "email_broadcasts_admin_read" ON public.email_broadcasts;
CREATE POLICY "email_broadcasts_admin_read" ON public.email_broadcasts
  FOR SELECT TO authenticated USING (public.is_admin());
REVOKE ALL ON public.email_broadcasts FROM anon;

-- 6e. marks_awarded NUMERIC(5,2) ceiling guard (pairs with the >= 0 check).
DO $$ BEGIN
  ALTER TABLE public.assignment_submissions
    ADD CONSTRAINT assignment_submissions_marks_ceiling
    CHECK (marks_awarded IS NULL OR marks_awarded <= 999.99) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
