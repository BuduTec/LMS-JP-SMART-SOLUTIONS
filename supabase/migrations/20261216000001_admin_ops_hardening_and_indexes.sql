-- Admin Operations 1-6 Hardening & Performance Indexes
-- SQL migration only (not applied automatically — review and apply in Supabase).
--
-- Verified against:
--   * supabase/migrations/20261102000001_create_core_schema.sql
--   * supabase/migrations/20261212000005_audit_log_hardening.sql (audit_logs indexes already present)
--
-- Live-schema correction (16 Dec 2026, after ERROR: column is_published
-- does not exist): live public.courses has status (course_status:
-- draft/published/coming_soon/archived), price + currency, and per-currency
-- rows in public.course_prices. It has NO is_published, price_jpy or
-- price_usd column, so no statement below references them on courses;
-- course publication is always courses.status. is_published belongs only
-- to modules/lessons/assessments; section 0 ensures those columns exist
-- (live drift guard) before any policy/function references them, and all
-- references are table-qualified so Postgres cannot resolve them against
-- courses.


-- =============================================================================
-- 0. Live-drift guard: is_published on modules/lessons/assessments only.
-- If a column is missing live, add it and backfill existing rows as
-- published (they were visible before; defaulting them to draft would
-- hide live curriculum), then set the draft default for new rows.
-- Lessons may carry the legacy `published` flag; copy it when present.
-- =============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='modules'
                   AND column_name='is_published') THEN
    ALTER TABLE public.modules ADD COLUMN is_published BOOLEAN;
    UPDATE public.modules SET is_published = TRUE;
    ALTER TABLE public.modules ALTER COLUMN is_published SET DEFAULT FALSE;
    ALTER TABLE public.modules ALTER COLUMN is_published SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='lessons'
                   AND column_name='is_published') THEN
    ALTER TABLE public.lessons ADD COLUMN is_published BOOLEAN;
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='lessons'
                 AND column_name='published') THEN
      EXECUTE 'UPDATE public.lessons SET is_published = COALESCE(published, TRUE)';
    ELSE
      UPDATE public.lessons SET is_published = TRUE;
    END IF;
    ALTER TABLE public.lessons ALTER COLUMN is_published SET DEFAULT FALSE;
    ALTER TABLE public.lessons ALTER COLUMN is_published SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema='public' AND table_name='assessments'
                   AND column_name='is_published') THEN
    ALTER TABLE public.assessments ADD COLUMN is_published BOOLEAN;
    UPDATE public.assessments SET is_published = TRUE;
    ALTER TABLE public.assessments ALTER COLUMN is_published SET DEFAULT FALSE;
    ALTER TABLE public.assessments ALTER COLUMN is_published SET NOT NULL;
  END IF;
END $$;

-- =============================================================================
-- 1. Search Trigram Extension & Indexes (pg_trgm + GIN)
-- =============================================================================
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Profiles search (students, staff directory, enrolment/payment/progress lookups)
CREATE INDEX IF NOT EXISTS idx_profiles_full_name_trgm
  ON public.profiles USING gin (full_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_profiles_email_trgm
  ON public.profiles USING gin (email gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_profiles_phone_trgm
  ON public.profiles USING gin (phone gin_trgm_ops);

-- Courses search
CREATE INDEX IF NOT EXISTS idx_courses_title_trgm
  ON public.courses USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_courses_slug_trgm
  ON public.courses USING gin (slug gin_trgm_ops);

-- Assessments search
CREATE INDEX IF NOT EXISTS idx_assessments_title_trgm
  ON public.assessments USING gin (title gin_trgm_ops);

-- Payments reference search
CREATE INDEX IF NOT EXISTS idx_payments_reference_trgm
  ON public.payments USING gin (payment_reference gin_trgm_ops);

-- Certificates number search
CREATE INDEX IF NOT EXISTS idx_certificates_number_trgm
  ON public.certificates USING gin (certificate_number gin_trgm_ops);

-- =============================================================================
-- 2. Composite Filter & Sort Indexes (B-tree)
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_profiles_role_active_created
  ON public.profiles (role, is_active, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_created_desc
  ON public.payments (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_status_course_currency_created
  ON public.payments (status, course_id, currency, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_enrolments_active_enrolled
  ON public.enrolments (is_active, enrolled_at DESC);

CREATE INDEX IF NOT EXISTS idx_enrolments_course_active_enrolled
  ON public.enrolments (course_id, is_active, enrolled_at DESC);

CREATE INDEX IF NOT EXISTS idx_assessment_attempts_started_desc
  ON public.assessment_attempts (started_at DESC);

CREATE INDEX IF NOT EXISTS idx_assessment_attempts_assessment_student_started
  ON public.assessment_attempts (assessment_id, student_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_certificates_course_valid_issued
  ON public.certificates (course_id, is_valid, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_course_completions_course_completed
  ON public.course_completions (course_id, completed_at DESC);

-- =============================================================================
-- 3. Atomic Last Active super_admin Protection Trigger (TOCTOU-safe)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.prevent_removing_last_super_admin()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_remaining_active_super_admins INTEGER;
BEGIN
  -- Only enforce when an active super_admin is being deleted, demoted, or deactivated.
  IF OLD.role = 'super_admin' AND OLD.is_active IS TRUE THEN
    IF TG_OP = 'DELETE'
       OR (TG_OP = 'UPDATE' AND (NEW.role IS DISTINCT FROM 'super_admin' OR NEW.is_active IS NOT TRUE)) THEN
      -- Serialize concurrent demotion/deactivation/deletion transactions so two
      -- parallel requests cannot both observe 2 active super_admins and remove both.
      PERFORM pg_advisory_xact_lock(hashtext('public.profiles:super_admin_guard'));

      SELECT COUNT(*)::INTEGER
        INTO v_remaining_active_super_admins
        FROM public.profiles
       WHERE id <> OLD.id
         AND role = 'super_admin'
         AND is_active IS TRUE;

      IF v_remaining_active_super_admins = 0 THEN
        RAISE EXCEPTION 'Cannot remove the last active super_admin.'
          USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_removing_last_super_admin ON public.profiles;

CREATE TRIGGER trg_prevent_removing_last_super_admin
  BEFORE UPDATE OF role, is_active OR DELETE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_removing_last_super_admin();

-- 4. RLS hardening: direct PostgREST must not bypass server-action guards.
-- NOTE (deploy order): apply AFTER code that moves enrolment writes to the
-- service role (createManualEnrolment/revokeEnrolment in src/actions/admin.ts);
-- dropping enrolments_admin_write first would RLS-deny those user-scoped
-- writes (revoke would match 0 rows with no error and falsely succeed).
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('admin','super_admin') AND is_active IS TRUE);
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp;
CREATE OR REPLACE FUNCTION public.is_instructor_or_admin()
RETURNS BOOLEAN AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('instructor','admin','super_admin') AND is_active IS TRUE);
$$ LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public, pg_temp;
-- Admins read profiles/payments/certificates/enrolments; writes go through
-- server actions using the service role (role, refund, certificate guards).
-- DROP IF EXISTS before every CREATE so a partial/re-run does not abort.
DROP POLICY IF EXISTS "profiles_admin_all" ON public.profiles;
DROP POLICY IF EXISTS "profiles_admin_select" ON public.profiles;
CREATE POLICY "profiles_admin_select" ON public.profiles FOR SELECT USING (public.is_admin());
DROP POLICY IF EXISTS "payments_admin_write" ON public.payments;
DROP POLICY IF EXISTS "certificates_admin_write" ON public.certificates;
DROP POLICY IF EXISTS "certificates_admin_select" ON public.certificates;
CREATE POLICY "certificates_admin_select" ON public.certificates FOR SELECT USING (public.is_admin());
DROP POLICY IF EXISTS "enrolments_admin_write" ON public.enrolments;
DROP POLICY IF EXISTS "enrolments_admin_select" ON public.enrolments;
CREATE POLICY "enrolments_admin_select" ON public.enrolments FOR SELECT USING (public.is_admin());
-- Progress/completion/attempt rows are certificate-eligibility inputs:
-- direct admin PostgREST writes would bypass step-up MFA, audit, the
-- 90% coverage RPC, and attempt-reset guards. Writes go through server
-- actions / SECURITY DEFINER RPCs using the service role; admins read.
DROP POLICY IF EXISTS "progress_admin" ON public.lesson_progress;
DROP POLICY IF EXISTS "progress_admin_select" ON public.lesson_progress;
CREATE POLICY "progress_admin_select" ON public.lesson_progress FOR SELECT USING (public.is_admin());
DROP POLICY IF EXISTS "completions_admin_write" ON public.course_completions;
DROP POLICY IF EXISTS "completions_admin_select" ON public.course_completions;
CREATE POLICY "completions_admin_select" ON public.course_completions FOR SELECT USING (public.is_admin());
DROP POLICY IF EXISTS "attempts_admin" ON public.assessment_attempts;
DROP POLICY IF EXISTS "attempts_admin_select" ON public.assessment_attempts;
CREATE POLICY "attempts_admin_select" ON public.assessment_attempts FOR SELECT USING (public.is_admin());
-- Own-profile update cannot change role/is_active/email_verified, and also
-- not email (profiles.email is used for staff-invite existence checks and
-- contact mail; letting users rewrite it enables spoofing/misdirection) or
-- created_at. Only full_name/phone/bio/avatar_url/updated_at may change,
-- and a deactivated account may not edit even its own profile.
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid() AND is_active IS TRUE)
  WITH CHECK (id = auth.uid()
    AND role = (SELECT role FROM public.profiles WHERE id = auth.uid())
    AND is_active = (SELECT is_active FROM public.profiles WHERE id = auth.uid())
    AND email_verified = (SELECT email_verified FROM public.profiles WHERE id = auth.uid())
    AND email = (SELECT email FROM public.profiles WHERE id = auth.uid())
    AND created_at = (SELECT created_at FROM public.profiles WHERE id = auth.uid()));
-- instructor_name drift: ensure column exists on fresh DBs.
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS instructor_name TEXT;

-- 5. Deactivated/demoted staff must lose direct-PostgREST access too.
-- The *_instructor_own policies (20261212000002) checked only
-- courses.instructor_id = auth.uid(): a demoted (role=student) or
-- deactivated instructor kept curriculum write + student-PII read via the
-- API, bypassing requireRole/getCaller. Add the active-staff check.
DROP POLICY IF EXISTS "modules_instructor_own" ON public.modules;
CREATE POLICY "modules_instructor_own" ON public.modules
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
                      WHERE c.id = course_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "lessons_instructor_own" ON public.lessons;
CREATE POLICY "lessons_instructor_own" ON public.lessons
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.modules m
                 JOIN public.courses c ON c.id = m.course_id
                 WHERE m.id = module_id AND m.course_id = lessons.course_id
                   AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.modules m
                      JOIN public.courses c ON c.id = m.course_id
                      WHERE m.id = module_id AND m.course_id = lessons.course_id
                        AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "lesson_resources_instructor_own" ON public.lesson_resources;
CREATE POLICY "lesson_resources_instructor_own" ON public.lesson_resources
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.lessons l
                 JOIN public.courses c ON c.id = l.course_id
                 WHERE l.id = lesson_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.lessons l
                      JOIN public.courses c ON c.id = l.course_id
                      WHERE l.id = lesson_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "assessments_instructor_own" ON public.assessments;
CREATE POLICY "assessments_instructor_own" ON public.assessments
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
                      WHERE c.id = course_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "questions_instructor_own" ON public.questions;
CREATE POLICY "questions_instructor_own" ON public.questions
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.assessments a
                 JOIN public.courses c ON c.id = a.course_id
                 WHERE a.id = assessment_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.assessments a
                      JOIN public.courses c ON c.id = a.course_id
                      WHERE a.id = assessment_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "options_instructor_own" ON public.question_options;
CREATE POLICY "options_instructor_own" ON public.question_options
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.questions q
                 JOIN public.assessments a ON a.id = q.assessment_id
                 JOIN public.courses c ON c.id = a.course_id
                 WHERE q.id = question_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.questions q
                      JOIN public.assessments a ON a.id = q.assessment_id
                      JOIN public.courses c ON c.id = a.course_id
                      WHERE q.id = question_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "enrolments_instructor_own" ON public.enrolments;
CREATE POLICY "enrolments_instructor_own" ON public.enrolments
  FOR SELECT TO authenticated
  USING (
    public.is_instructor_or_admin()
    AND is_active = true
    AND (expires_at IS NULL OR expires_at > now())
    AND EXISTS (SELECT 1 FROM public.courses c
                WHERE c.id = course_id AND c.instructor_id = auth.uid())
  );
-- profiles_instructor_students delegates to this helper; require the caller
-- to still be active staff, not merely the recorded course instructor.
CREATE OR REPLACE FUNCTION public.is_instructor_of_student(p_student_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.profiles p
                WHERE p.id = auth.uid()
                  AND p.role IN ('instructor','admin','super_admin')
                  AND p.is_active IS TRUE)
    AND EXISTS (
      SELECT 1
      FROM public.enrolments e
      JOIN public.courses c ON c.id = e.course_id
      WHERE e.student_id = p_student_id
        AND c.instructor_id = auth.uid()
        AND e.is_active = true
        AND (e.expires_at IS NULL OR e.expires_at > now())
    );
$$;
REVOKE EXECUTE ON FUNCTION public.is_instructor_of_student(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.is_instructor_of_student(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_instructor_of_student(uuid) TO authenticated, service_role;
-- Community moderation: deactivated instructor/moderator loses moderator
-- powers (announcements_course_write, posts/replies policies delegate here).
CREATE OR REPLACE FUNCTION public.is_course_moderator(p_course_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_admin()
      OR (
        EXISTS (SELECT 1 FROM public.profiles p
                WHERE p.id = auth.uid() AND p.is_active IS TRUE)
        AND (
          (public.is_instructor_or_admin() AND EXISTS (
            SELECT 1 FROM public.courses c
            WHERE c.id = p_course_id AND c.instructor_id = auth.uid()))
          OR EXISTS (
            SELECT 1 FROM public.community_moderators m
            WHERE m.course_id = p_course_id AND m.user_id = auth.uid())
        )
      );
$$;
-- Platform settings: old policy checked role='super_admin' with no
-- is_active, so a deactivated super_admin could flip maintenance mode /
-- certificates_enabled via PostgREST. (Inline EXISTS, not is_admin(),
-- because this table is super_admin-only.)
DROP POLICY IF EXISTS "settings_super_admin_write" ON public.platform_settings;
CREATE POLICY "settings_super_admin_write" ON public.platform_settings FOR ALL
  USING (EXISTS (SELECT 1 FROM public.profiles
                 WHERE id = auth.uid() AND role = 'super_admin' AND is_active IS TRUE))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles
                 WHERE id = auth.uid() AND role = 'super_admin' AND is_active IS TRUE));
-- Disabled accounts have no access anywhere (app rule since 11 Dec): make
-- enrolment-based RLS honour it too, else a deactivated student keeps
-- lesson/assessment/community reads via direct PostgREST.
CREATE OR REPLACE FUNCTION public.is_enrolled(p_course_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.enrolments e
    JOIN public.profiles p ON p.id = e.student_id
    WHERE e.student_id = auth.uid() AND e.course_id = p_course_id
      AND e.is_active IS TRUE AND p.is_active IS TRUE
      AND (e.expires_at IS NULL OR e.expires_at > now())
  );
$$;
CREATE OR REPLACE FUNCTION public.has_active_enrolment()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.enrolments e
    JOIN public.profiles p ON p.id = e.student_id
    WHERE e.student_id = auth.uid()
      AND e.is_active = true AND p.is_active IS TRUE
      AND (e.expires_at IS NULL OR e.expires_at > now())
  );
$$;
REVOKE EXECUTE ON FUNCTION public.has_active_enrolment() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_active_enrolment() TO anon, authenticated, service_role;
-- get_assessment_questions: instructor branch must also require active
-- staff (signature/body otherwise identical to 20261212000002).
CREATE OR REPLACE FUNCTION public.get_assessment_questions(p_assessment_id uuid)
RETURNS TABLE (
  question_id uuid,
  question_text text,
  question_type text,
  marks integer,
  sort_order integer,
  options jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    q.id,
    q.question_text,
    q.question_type,
    q.marks,
    q.sort_order,
    COALESCE(
      jsonb_agg(
        jsonb_build_object('id', o.id, 'option_text', o.option_text)
        ORDER BY o.sort_order
      ) FILTER (WHERE o.id IS NOT NULL),
      '[]'::jsonb
    )
  FROM public.questions q
  JOIN public.assessments a ON a.id = q.assessment_id
  LEFT JOIN public.question_options o ON o.question_id = q.id
  WHERE q.assessment_id = p_assessment_id
    AND auth.uid() IS NOT NULL
    AND (
      public.is_admin()
      OR (a.is_published = true AND public.is_enrolled(a.course_id))
      OR (public.is_instructor_or_admin() AND EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = a.course_id AND c.instructor_id = auth.uid()
      ))
    )
  GROUP BY q.id, q.question_text, q.question_type, q.marks, q.sort_order
  ORDER BY q.sort_order;
$$;
REVOKE EXECUTE ON FUNCTION public.get_assessment_questions(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_assessment_questions(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_assessment_questions(uuid) TO authenticated, service_role;
-- assessments_enrolled / progress instructor branches: same active check.
DROP POLICY IF EXISTS "assessments_enrolled" ON public.assessments;
CREATE POLICY "assessments_enrolled" ON public.assessments
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (assessments.is_published = true AND public.is_enrolled(assessments.course_id))
    OR (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
               WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  );

-- 6. Third-pass completion of section 5 (same deactivated/demoted-staff
--    and unscoped-instructor class, verified against the final policy
--    state of all earlier migrations).
--
-- 6a. Assignments/submissions: the 20261102000002 policies granted
--     FOR ALL to is_instructor_or_admin() with no course scoping, so any
--     active instructor could create/delete assignments and read, grade
--     or delete submissions for every course via PostgREST, bypassing
--     requireCourseAccess. (No app code reads these tables today;
--     assignments_enabled defaults false.) Scope instructors to their
--     own courses; admins keep full access; students keep own rows.
DROP POLICY IF EXISTS "assignments_admin_write" ON public.assignments;
DROP POLICY IF EXISTS "assignments_admin_all" ON public.assignments;
CREATE POLICY "assignments_admin_all" ON public.assignments
  FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS "assignments_instructor_own" ON public.assignments;
CREATE POLICY "assignments_instructor_own" ON public.assignments
  FOR ALL TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (SELECT 1 FROM public.courses c
                      WHERE c.id = course_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "submissions_admin_write" ON public.assignment_submissions;
DROP POLICY IF EXISTS "submissions_admin_all" ON public.assignment_submissions;
CREATE POLICY "submissions_admin_all" ON public.assignment_submissions
  FOR ALL TO authenticated
  USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS "submissions_instructor_own" ON public.assignment_submissions;
CREATE POLICY "submissions_instructor_own" ON public.assignment_submissions
  FOR SELECT TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (
           SELECT 1 FROM public.assignments a
           JOIN public.courses c ON c.id = a.course_id
           WHERE a.id = assignment_id AND c.instructor_id = auth.uid()));
DROP POLICY IF EXISTS "submissions_instructor_grade" ON public.assignment_submissions;
CREATE POLICY "submissions_instructor_grade" ON public.assignment_submissions
  FOR UPDATE TO authenticated
  USING (public.is_instructor_or_admin() AND EXISTS (
           SELECT 1 FROM public.assignments a
           JOIN public.courses c ON c.id = a.course_id
           WHERE a.id = assignment_id AND c.instructor_id = auth.uid()))
  WITH CHECK (public.is_instructor_or_admin() AND EXISTS (
           SELECT 1 FROM public.assignments a
           JOIN public.courses c ON c.id = a.course_id
           WHERE a.id = assignment_id AND c.instructor_id = auth.uid()));
-- submissions_own also ORed is_instructor_or_admin() (any instructor read
-- every submission); own-course instructor read is the policy above.
DROP POLICY IF EXISTS "submissions_own" ON public.assignment_submissions;
CREATE POLICY "submissions_own" ON public.assignment_submissions
  FOR SELECT TO authenticated
  USING (student_id = auth.uid() OR public.is_admin());

-- 6b. Remaining instructor_id-only branches (demoted/deactivated
--     instructor kept access): moderator list read and draft-course
--     slideshow images. Public-catalogue branch unchanged.
DROP POLICY IF EXISTS "moderators_admin_instructor_read" ON public.community_moderators;
CREATE POLICY "moderators_admin_instructor_read" ON public.community_moderators
  FOR SELECT TO authenticated
  USING (public.is_admin()
         OR (public.is_instructor_or_admin() AND EXISTS (
               SELECT 1 FROM public.courses c
               WHERE c.id = course_id AND c.instructor_id = auth.uid())));

-- modules_enrolled_or_admin (20261102000002) referenced unqualified
-- is_published inside a courses EXISTS; courses has status, not
-- is_published. Recreate fully qualified: module published + course
-- status published for the public branch.
DROP POLICY IF EXISTS "modules_enrolled_or_admin" ON public.modules;
CREATE POLICY "modules_enrolled_or_admin" ON public.modules
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_enrolled(modules.course_id)
    OR (modules.is_published = true AND EXISTS (
          SELECT 1 FROM public.courses c
          WHERE c.id = modules.course_id AND c.status = 'published'))
  );
DROP POLICY IF EXISTS course_images_public_catalogue ON public.course_images;
CREATE POLICY course_images_public_catalogue ON public.course_images FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.courses c
      WHERE c.id = course_images.course_id
        AND c.status IN ('published', 'coming_soon')
    )
    OR (public.is_instructor_or_admin() AND EXISTS (
      SELECT 1 FROM public.courses c
      WHERE c.id = course_images.course_id
        AND c.instructor_id = auth.uid()
    ))
  );

-- 6c. get_my_role() returned the role of a deactivated account (and had
--     no search_path). No app/policy caller today; make it active-only
--     so a future caller cannot resurrect deactivated staff access.
-- Live drift: live get_my_role() returns text (profiles.role is text live,
-- not the user_role enum in repo migrations); CREATE OR REPLACE cannot
-- change return type, so match live text and cast explicitly.
CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT role::text FROM public.profiles
   WHERE id = auth.uid() AND is_active IS TRUE;
$$;

-- 6d. record_course_completion (20261214000002) checked only
--     auth.uid(): a deactivated account with completed progress rows
--     could still mint a course_completions row (certificate-eligibility
--     input) via direct RPC. Body otherwise identical.
CREATE OR REPLACE FUNCTION public.record_course_completion(p_course_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_total int; v_done int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles
              WHERE id = auth.uid() AND is_active IS NOT TRUE) THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;
  SELECT count(*) INTO v_total
    FROM public.lessons l
    JOIN public.modules m ON m.id = l.module_id
   WHERE l.course_id = p_course_id AND l.is_published = true
     AND m.is_published = true;
  SELECT count(*) INTO v_done
    FROM public.lesson_progress lp
    JOIN public.lessons l ON l.id = lp.lesson_id
    JOIN public.modules m ON m.id = l.module_id
   WHERE lp.student_id = auth.uid() AND lp.course_id = p_course_id
     AND lp.completed = true AND l.is_published = true
     AND m.is_published = true;
  IF v_total > 0 AND v_done >= v_total THEN
    INSERT INTO public.course_completions (student_id, course_id)
    VALUES (auth.uid(), p_course_id)
    ON CONFLICT (student_id, course_id) DO NOTHING;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.record_course_completion(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_course_completion(uuid) TO authenticated, service_role;

-- 6e. Community author RPCs/policies: a deactivated author could still
--     edit/soft-delete their own posts and replies via direct RPC or
--     PostgREST DELETE (moderator branches already active-checked via
--     is_course_moderator in section 5). Bodies otherwise identical to
--     20261204000003 / 20261204000004.
CREATE OR REPLACE FUNCTION public.edit_own_post(p_post_id uuid, p_title text, p_body text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.community_posts
  SET title = p_title, body = p_body, updated_at = now()
  WHERE id = p_post_id AND author_id = auth.uid() AND deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM public.profiles p
                 WHERE p.id = auth.uid() AND p.is_active IS TRUE);
  RETURN FOUND;
END;
$$;
CREATE OR REPLACE FUNCTION public.edit_own_reply(p_reply_id uuid, p_body text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.community_replies
  SET body = p_body, updated_at = now()
  WHERE id = p_reply_id AND author_id = auth.uid() AND deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM public.profiles p
                 WHERE p.id = auth.uid() AND p.is_active IS TRUE);
  RETURN FOUND;
END;
$$;
CREATE OR REPLACE FUNCTION public.soft_delete_post(p_post_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_course_id uuid; v_author_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles
                  WHERE id = auth.uid() AND is_active IS TRUE) THEN
    RETURN false;
  END IF;
  SELECT course_id, author_id INTO v_course_id, v_author_id
    FROM public.community_posts WHERE id = p_post_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_author_id <> auth.uid() AND NOT public.is_course_moderator(v_course_id) THEN
    RETURN false;
  END IF;
  UPDATE public.community_posts SET deleted_at = now() WHERE id = p_post_id;
  RETURN true;
END;
$$;
CREATE OR REPLACE FUNCTION public.soft_delete_reply(p_reply_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_course_id uuid; v_author_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles
                  WHERE id = auth.uid() AND is_active IS TRUE) THEN
    RETURN false;
  END IF;
  SELECT p.course_id, r.author_id INTO v_course_id, v_author_id
    FROM public.community_replies r
    JOIN public.community_posts p ON p.id = r.post_id
   WHERE r.id = p_reply_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_author_id <> auth.uid() AND NOT public.is_course_moderator(v_course_id) THEN
    RETURN false;
  END IF;
  UPDATE public.community_replies SET deleted_at = now() WHERE id = p_reply_id;
  RETURN true;
END;
$$;
DROP POLICY IF EXISTS posts_delete ON public.community_posts;
CREATE POLICY posts_delete ON public.community_posts
  FOR DELETE TO authenticated
  USING ((author_id = auth.uid()
          AND EXISTS (SELECT 1 FROM public.profiles p
                       WHERE p.id = auth.uid() AND p.is_active IS TRUE))
         OR public.is_course_moderator(course_id));
DROP POLICY IF EXISTS replies_delete ON public.community_replies;
CREATE POLICY replies_delete ON public.community_replies
  FOR DELETE TO authenticated
  USING ((author_id = auth.uid()
          AND EXISTS (SELECT 1 FROM public.profiles p
                       WHERE p.id = auth.uid() AND p.is_active IS TRUE))
         OR EXISTS (SELECT 1 FROM public.community_posts p
                     WHERE p.id = post_id
                       AND public.is_course_moderator(p.course_id)));
