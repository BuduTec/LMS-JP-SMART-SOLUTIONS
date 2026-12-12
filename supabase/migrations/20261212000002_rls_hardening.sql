-- RLS hardening (12 Dec 2026) — Hydrogen production audit, RLS batch.
-- Apply live only AFTER the matching code deploys (notifications expiry
-- filter + instructor students expiry filter), immediately after deploy.
-- Record only; do not re-run blindly. Idempotent drops where possible.
-- Every old policy/function/column named below was verified against
-- supabase/migrations/* and src/types/database.ts on main e3c7055.
--
-- Decisions (Emmanuel, 12 Dec 2026): instructors see only their own
-- courses/students; students never read question explanations or the
-- answer key directly; public instructor exposure is safe columns only;
-- expired enrolments grant nothing, including announcements.

-- ============================================================
-- 1. Questions: drop direct student read (explanation leak).
--    Old: questions_enrolled_read (20261102000002) let any enrolled
--    student SELECT questions rows including `explanation`.
--    App already reads via get_assessment_questions()
--    (src/actions/assessment.ts rpc; no is_correct, no explanation).
--    Harden that function: students only when assessment published
--    AND enrolled (is_enrolled already enforces expiry since
--    20261211000001); admin or course instructor always.
--    Return signature unchanged from 20261204000002 exactly:
--    (question_id, question_text, question_type, marks, sort_order,
--     options jsonb) — CREATE OR REPLACE is safe.
-- ============================================================
DROP POLICY IF EXISTS "questions_enrolled_read" ON public.questions;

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
      OR EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = a.course_id AND c.instructor_id = auth.uid()
      )
    )
  GROUP BY q.id, q.question_text, q.question_type, q.marks, q.sort_order
  ORDER BY q.sort_order;
$$;
REVOKE EXECUTE ON FUNCTION public.get_assessment_questions(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_assessment_questions(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_assessment_questions(uuid) TO authenticated, service_role;

-- ============================================================
-- 2. Public instructor profiles: safe columns only.
--    Old: profiles_public_instructors (20261102000002) FOR SELECT
--    USING (role='instructor') with no TO clause and default table
--    grants — anon/authenticated could read email/phone of every
--    instructor, active or not.
--    New: anon-only policy (active instructors), column-level grant
--    for anon (id, full_name, role, bio, avatar_url — all verified
--    columns on profiles), and a safe-columns view for app use.
--    NOTE: authenticated students embedding instructor profiles
--    (public course page) may get a null embed under this policy;
--    the view below is the supported read path. Flagged in PR.
-- ============================================================
DROP POLICY IF EXISTS "profiles_public_instructors" ON public.profiles;
CREATE POLICY "profiles_public_instructors" ON public.profiles
  FOR SELECT TO anon
  USING (role = 'instructor' AND is_active = true);

REVOKE SELECT ON public.profiles FROM anon;
GRANT SELECT (id, full_name, role, bio, avatar_url) ON public.profiles TO anon;

-- View intentionally NOT security_invoker: it is a public directory of
-- safe columns only, filtered to active instructors in the view body.
-- Supabase linter will flag it as a security-definer view; that is the
-- accepted trade-off so authenticated users can read safe instructor
-- columns without a profiles row policy exposing email/phone.
CREATE OR REPLACE VIEW public.public_instructor_profiles
  WITH (security_invoker = false, security_barrier = true) AS
  SELECT id, full_name, role, bio, avatar_url
  FROM public.profiles
  WHERE role = 'instructor' AND is_active = true;
REVOKE ALL ON public.public_instructor_profiles FROM PUBLIC;
GRANT SELECT ON public.public_instructor_profiles TO anon, authenticated, service_role;

-- ============================================================
-- 3. Instructor write scoping.
--    Old: modules_admin_write / lessons_admin_write /
--    lesson_resources_admin_write / assessments_admin_write /
--    questions_admin / options_admin (all 20261102000002) were
--    FOR ALL USING (is_instructor_or_admin()) — any instructor could
--    write any course's curriculum/assessments via PostgREST.
--    New: admin_all (is_admin) + instructor_own scoped through the
--    parent course's instructor_id = auth.uid(). Lessons also
--    require the module to belong to the same course.
--    Courses: courses_admin_all + courses_instructor_own already
--    existed; instructor update gains WITH CHECK so ownership
--    cannot be reassigned.
-- ============================================================
DROP POLICY IF EXISTS "courses_instructor_own" ON public.courses;
CREATE POLICY "courses_instructor_own" ON public.courses
  FOR UPDATE TO authenticated
  USING (instructor_id = auth.uid() AND is_instructor_or_admin())
  WITH CHECK (instructor_id = auth.uid() AND is_instructor_or_admin());

DROP POLICY IF EXISTS "modules_admin_write" ON public.modules;
DROP POLICY IF EXISTS "modules_admin_all" ON public.modules;
DROP POLICY IF EXISTS "modules_instructor_own" ON public.modules;
CREATE POLICY "modules_admin_all" ON public.modules
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "modules_instructor_own" ON public.modules
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.courses c
                      WHERE c.id = course_id AND c.instructor_id = auth.uid()));

DROP POLICY IF EXISTS "lessons_admin_write" ON public.lessons;
DROP POLICY IF EXISTS "lessons_admin_all" ON public.lessons;
DROP POLICY IF EXISTS "lessons_instructor_own" ON public.lessons;
CREATE POLICY "lessons_admin_all" ON public.lessons
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "lessons_instructor_own" ON public.lessons
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.modules m
                 JOIN public.courses c ON c.id = m.course_id
                 WHERE m.id = module_id AND m.course_id = lessons.course_id
                   AND c.instructor_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.modules m
                      JOIN public.courses c ON c.id = m.course_id
                      WHERE m.id = module_id AND m.course_id = lessons.course_id
                        AND c.instructor_id = auth.uid()));

DROP POLICY IF EXISTS "lesson_resources_admin_write" ON public.lesson_resources;
DROP POLICY IF EXISTS "lesson_resources_admin_all" ON public.lesson_resources;
DROP POLICY IF EXISTS "lesson_resources_instructor_own" ON public.lesson_resources;
CREATE POLICY "lesson_resources_admin_all" ON public.lesson_resources
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "lesson_resources_instructor_own" ON public.lesson_resources
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.lessons l
                 JOIN public.courses c ON c.id = l.course_id
                 WHERE l.id = lesson_id AND c.instructor_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.lessons l
                      JOIN public.courses c ON c.id = l.course_id
                      WHERE l.id = lesson_id AND c.instructor_id = auth.uid()));

DROP POLICY IF EXISTS "assessments_admin_write" ON public.assessments;
DROP POLICY IF EXISTS "assessments_admin_all" ON public.assessments;
DROP POLICY IF EXISTS "assessments_instructor_own" ON public.assessments;
CREATE POLICY "assessments_admin_all" ON public.assessments
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "assessments_instructor_own" ON public.assessments
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.courses c
                      WHERE c.id = course_id AND c.instructor_id = auth.uid()));

DROP POLICY IF EXISTS "questions_admin" ON public.questions;
DROP POLICY IF EXISTS "questions_admin_all" ON public.questions;
DROP POLICY IF EXISTS "questions_instructor_own" ON public.questions;
CREATE POLICY "questions_admin_all" ON public.questions
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "questions_instructor_own" ON public.questions
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.assessments a
                 JOIN public.courses c ON c.id = a.course_id
                 WHERE a.id = assessment_id AND c.instructor_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.assessments a
                      JOIN public.courses c ON c.id = a.course_id
                      WHERE a.id = assessment_id AND c.instructor_id = auth.uid()));

DROP POLICY IF EXISTS "options_admin" ON public.question_options;
DROP POLICY IF EXISTS "options_admin_all" ON public.question_options;
DROP POLICY IF EXISTS "options_instructor_own" ON public.question_options;
CREATE POLICY "options_admin_all" ON public.question_options
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());
CREATE POLICY "options_instructor_own" ON public.question_options
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.questions q
                 JOIN public.assessments a ON a.id = q.assessment_id
                 JOIN public.courses c ON c.id = a.course_id
                 WHERE q.id = question_id AND c.instructor_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.questions q
                      JOIN public.assessments a ON a.id = q.assessment_id
                      JOIN public.courses c ON c.id = a.course_id
                      WHERE q.id = question_id AND c.instructor_id = auth.uid()));

-- ============================================================
-- 4. Instructor read of own students.
--    Old: enrolments_own / profiles_select_own gave instructors no
--    read of their students (Batch 3 flag: students page empty
--    under RLS). Helper is SECURITY DEFINER so its enrolments read
--    bypasses RLS — no policy recursion between profiles and
--    enrolments. Active + unexpired own-course enrolment only.
-- ============================================================
CREATE OR REPLACE FUNCTION public.is_instructor_of_student(p_student_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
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

DROP POLICY IF EXISTS "enrolments_instructor_own" ON public.enrolments;
CREATE POLICY "enrolments_instructor_own" ON public.enrolments
  FOR SELECT TO authenticated
  USING (
    is_active = true
    AND (expires_at IS NULL OR expires_at > now())
    AND EXISTS (SELECT 1 FROM public.courses c
                WHERE c.id = course_id AND c.instructor_id = auth.uid())
  );

DROP POLICY IF EXISTS "profiles_instructor_students" ON public.profiles;
CREATE POLICY "profiles_instructor_students" ON public.profiles
  FOR SELECT TO authenticated
  USING (public.is_instructor_of_student(id));

-- ============================================================
-- 5. Lesson progress write scoping.
--    Old: progress_own_write / progress_own_update
--    (20261102000002) checked only student_id = auth.uid() — a
--    student could write progress for any lesson/course pair.
--    New: own row, lesson belongs to the stated course, and the
--    student is currently enrolled (active+unexpired via
--    is_enrolled) or staff (admin or the course instructor).
--    course_id is NOT NULL in schema; checked anyway.
--    NOTE: /api/video/progress writes may now be rejected for
--    expired/non-enrolled users — intended; flagged in PR.
-- ============================================================
DROP POLICY IF EXISTS "progress_own_write" ON public.lesson_progress;
CREATE POLICY "progress_own_write" ON public.lesson_progress
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND course_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.lessons l
                WHERE l.id = lesson_id AND l.course_id = lesson_progress.course_id)
    AND (
      public.is_enrolled(course_id)
      OR public.is_admin()
      OR EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "progress_own_update" ON public.lesson_progress;
CREATE POLICY "progress_own_update" ON public.lesson_progress
  FOR UPDATE TO authenticated
  USING (student_id = auth.uid() OR public.is_admin())
  WITH CHECK (
    student_id = auth.uid()
    AND course_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.lessons l
                WHERE l.id = lesson_id AND l.course_id = lesson_progress.course_id)
    AND (
      public.is_enrolled(course_id)
      OR public.is_admin()
      OR EXISTS (SELECT 1 FROM public.courses c
                 WHERE c.id = course_id AND c.instructor_id = auth.uid())
    )
  );

-- ============================================================
-- 6. Announcement eligibility respects expiry.
--    Old: has_active_enrolment() (20261204000003) checked
--    is_active only — expired enrolments kept global announcements.
-- ============================================================
CREATE OR REPLACE FUNCTION public.has_active_enrolment()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.enrolments
    WHERE student_id = auth.uid()
      AND is_active = true
      AND (expires_at IS NULL OR expires_at > now())
  );
$$;
REVOKE EXECUTE ON FUNCTION public.has_active_enrolment() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_active_enrolment() TO anon, authenticated, service_role;

-- ============================================================
-- 7. Assessments: students see published only.
--    Old: assessments_enrolled (20261102000002) was
--    public.is_admin() OR public.is_enrolled(course_id) — draft assessments
--    leaked to enrolled students.
-- ============================================================
DROP POLICY IF EXISTS "assessments_enrolled" ON public.assessments;
CREATE POLICY "assessments_enrolled" ON public.assessments
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (is_published = true AND public.is_enrolled(course_id))
    OR EXISTS (SELECT 1 FROM public.courses c
               WHERE c.id = course_id AND c.instructor_id = auth.uid())
  );
