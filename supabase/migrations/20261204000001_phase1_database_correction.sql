-- ============================================================
-- Academy 2.0 — Phase 1 database correction (additive only)
-- File: supabase/migrations/20261204000001_phase1_database_correction.sql
-- Applied to live project wloxgtyqwktyksgqiitu on 2026-12-04.
-- Precondition (verified 4 Dec 2026): modules, course_modules,
-- lessons, lesson_progress, enrolments, payments,
-- course_completions are all EMPTY. If any of them gains rows
-- before this runs, stop and re-plan the repoint.
-- Source: phase-0-architecture-plan-2026-12-04.md §C.3 (exact SQL).
-- Rules: no DROP TABLE, no DROP COLUMN, no data deletion, no
-- DELETE/UPDATE of existing rows.
-- ============================================================

-- 1. Canonical module table: repoint lessons.module_id
--    from legacy course_modules to modules.
ALTER TABLE public.lessons DROP CONSTRAINT lessons_module_id_fkey;
ALTER TABLE public.lessons ADD CONSTRAINT lessons_module_id_fkey
  FOREIGN KEY (module_id) REFERENCES public.modules(id) ON DELETE CASCADE;

-- 2. Every lesson always knows its course.
ALTER TABLE public.lessons ALTER COLUMN course_id SET NOT NULL;

-- 3. Video provider + processing status on lessons.
ALTER TABLE public.lessons
  ADD COLUMN video_provider TEXT NOT NULL DEFAULT 'cloudflare'
  CHECK (video_provider IN ('cloudflare', 'youtube'));
ALTER TABLE public.lessons
  ADD COLUMN video_status TEXT NOT NULL DEFAULT 'none'
  CHECK (video_status IN ('none', 'uploading', 'processing', 'ready', 'error'));

-- 4. completed_at must be NULL until the lesson is actually completed.
ALTER TABLE public.lesson_progress ALTER COLUMN completed_at DROP NOT NULL;
ALTER TABLE public.lesson_progress ALTER COLUMN completed_at DROP DEFAULT;

-- 5. Value guards on TEXT columns that carry an enum default.
--    CORRECTION (found during application, 4 Dec 2026): the plan's
--    §C.3 step 5 assumed no CHECK constraints existed (plan §B3.19).
--    In fact BOTH already exist — and with BROADER value lists than
--    the plan proposed:
--      courses_status_check: status IN ('draft','coming_soon','published','archived')
--      profiles_role_check:  role IN ('student','instructor','staff','admin','super_admin')
--    The plan's narrower lists ('draft','published','archived' and
--    'student','instructor','admin','super_admin') would have REMOVED
--    the legitimate 'coming_soon' course status (roadmap §course
--    statuses: Draft / Coming Soon / Published / Archived) and the
--    'staff' role. The ADD CONSTRAINT statements were therefore NOT
--    run; the existing constraints already provide the value guard.
--    No action needed here. (The first application attempt failed
--    with 42710 "already exists" and rolled back cleanly; the
--    policies in steps 6-7 were then applied separately.)
--    -- ALTER TABLE public.courses ADD CONSTRAINT courses_status_check
--    --   CHECK (status IN ('draft', 'published', 'archived'));
--    -- ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check
--    --   CHECK (role IN ('student', 'instructor', 'admin', 'super_admin'));

-- 6. H5 (corrected): students may create their OWN pending payment row.
--    Enrolment and completion are deliberately NOT opened to students
--    (see plan §C.2) — they are created server-side only.
CREATE POLICY payments_own_insert ON public.payments FOR INSERT
  WITH CHECK (student_id = auth.uid());

-- 7. Rate-limit fix: students may read their OWN video access logs,
--    so the token route's 20/hour count works.
CREATE POLICY video_logs_own_select ON public.video_access_logs FOR SELECT
  USING (student_id = auth.uid());

-- 8. Lesson visibility: previews only for published lessons of
--    published courses; the public-course policy now uses modules
--    (not legacy course_modules) and the current is_published flag.
DROP POLICY IF EXISTS lessons_preview_public ON public.lessons;
CREATE POLICY lessons_preview_public ON public.lessons FOR SELECT
  USING (
    (is_preview = true AND is_published = true
      AND EXISTS (SELECT 1 FROM public.courses c
                  WHERE c.id = lessons.course_id AND c.status = 'published'))
    OR is_admin()
    OR is_enrolled(course_id)
  );

DROP POLICY IF EXISTS lessons_public_published_course ON public.lessons;
CREATE POLICY lessons_public_published_course ON public.lessons FOR SELECT
  USING (
    is_published = true
    AND EXISTS (SELECT 1 FROM public.modules m
                JOIN public.courses c ON c.id = m.course_id
                WHERE m.id = lessons.module_id
                  AND c.status = 'published'
                  AND m.is_published = true)
  );

-- 9. Policy cleanup: drop duplicates and dead policies (no data touched).
DROP POLICY IF EXISTS lessons_admin_all ON public.lessons;          -- dup of lessons_admin_write
DROP POLICY IF EXISTS progress_admin_all ON public.lesson_progress; -- dup of progress_admin
DROP POLICY IF EXISTS progress_modify_own ON public.lesson_progress;-- dead (students table)
DROP POLICY IF EXISTS progress_select_own ON public.lesson_progress;-- dead (students table)
DROP POLICY IF EXISTS enrollments_select_own ON public.enrollments; -- dead (students table)
DROP POLICY IF EXISTS event_registrations_select_own ON public.event_registrations; -- dead
DROP POLICY IF EXISTS referrals_select_own ON public.referrals;     -- dead (students table)
DROP POLICY IF EXISTS modules_admin_all ON public.course_modules;   -- legacy table, inert after repoint
DROP POLICY IF EXISTS modules_public_published_course ON public.course_modules; -- legacy table

-- 10. Course completion, recorded server-side only (H5, corrected).
--     Verifies all published lessons are completed, then inserts.
CREATE OR REPLACE FUNCTION public.record_course_completion(p_course_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total int;
  v_done int;
BEGIN
  SELECT count(*) INTO v_total
    FROM public.lessons
    WHERE course_id = p_course_id AND is_published = true;
  SELECT count(*) INTO v_done
    FROM public.lesson_progress lp
    JOIN public.lessons l ON l.id = lp.lesson_id
    WHERE lp.student_id = auth.uid()
      AND lp.course_id = p_course_id
      AND lp.completed = true
      AND l.is_published = true;
  IF v_total > 0 AND v_done >= v_total THEN
    INSERT INTO public.course_completions (student_id, course_id)
    VALUES (auth.uid(), p_course_id)
    ON CONFLICT (student_id, course_id) DO NOTHING;
  END IF;
END;
$$;

-- ============================================================
-- ROLLBACK (before any lessons exist under the new structure).
-- Reverse order; every step reversible without data loss.
-- Once the first real lesson is created against `modules`,
-- rolling the FK back would require a data migration.
-- ============================================================
-- 1. DROP FUNCTION public.record_course_completion(uuid);
-- 2. Re-create the dropped policies from their recorded definitions
--    (captured live 4 Dec 2026, before this migration ran):
--
--    lessons_preview_public (lessons, SELECT, PUBLIC):
--      USING ((is_preview = true) OR is_admin() OR is_enrolled(course_id))
--    lessons_public_published_course (lessons, SELECT, anon+authenticated):
--      USING ((published = true) AND (EXISTS (SELECT 1 FROM (course_modules m
--        JOIN courses c ON (c.id = m.course_id))
--        WHERE (m.id = lessons.module_id) AND (c.status = 'published'))))
--    lessons_admin_all (lessons, ALL, authenticated):
--      USING (current_user_role() = ANY (ARRAY['admin','super_admin']))
--      WITH CHECK (same)
--    progress_admin_all (lesson_progress, ALL, authenticated):
--      USING (current_user_role() = ANY (ARRAY['admin','super_admin']))
--      WITH CHECK (same)
--    progress_modify_own (lesson_progress, INSERT, authenticated):
--      WITH CHECK (EXISTS (SELECT 1 FROM students s
--        WHERE (s.id = lesson_progress.student_id) AND (s.auth_user_id = auth.uid())))
--    progress_select_own (lesson_progress, SELECT, authenticated):
--      USING (EXISTS (SELECT 1 FROM students s
--        WHERE (s.id = lesson_progress.student_id) AND (s.auth_user_id = auth.uid())))
--    enrollments_select_own (enrollments, SELECT, authenticated):
--      USING (EXISTS (SELECT 1 FROM students s
--        WHERE (s.id = enrollments.student_id) AND (s.auth_user_id = auth.uid())))
--    event_registrations_select_own (event_registrations, SELECT, authenticated):
--      USING (EXISTS (SELECT 1 FROM students s
--        WHERE (s.id = event_registrations.student_id) AND (s.auth_user_id = auth.uid())))
--    referrals_select_own (referrals, SELECT, authenticated):
--      USING (EXISTS (SELECT 1 FROM students s
--        WHERE (s.id = referrals.referrer_id) AND (s.auth_user_id = auth.uid())))
--    modules_admin_all (course_modules, ALL, authenticated):
--      USING (current_user_role() = ANY (ARRAY['admin','super_admin']))
--      WITH CHECK (same)
--    modules_public_published_course (course_modules, SELECT, anon+authenticated):
--      USING (EXISTS (SELECT 1 FROM courses c
--        WHERE (c.id = course_modules.course_id) AND (c.status = 'published')))
-- 3. DROP POLICY video_logs_own_select ON public.video_access_logs;
--    DROP POLICY payments_own_insert ON public.payments;
-- 4. (Step 5 was NOT applied — the CHECK constraints pre-existed.
--    Do NOT drop courses_status_check or profiles_role_check;
--    they belong to the pre-Phase-1 schema.)
-- 5. ALTER TABLE public.lesson_progress ALTER COLUMN completed_at SET NOT NULL;
--    ALTER TABLE public.lesson_progress ALTER COLUMN completed_at SET DEFAULT now();
-- 6. ALTER TABLE public.lessons DROP COLUMN video_status;
--    ALTER TABLE public.lessons DROP COLUMN video_provider;
-- 7. ALTER TABLE public.lessons ALTER COLUMN course_id DROP NOT NULL;
-- 8. ALTER TABLE public.lessons DROP CONSTRAINT lessons_module_id_fkey;
--    ALTER TABLE public.lessons ADD CONSTRAINT lessons_module_id_fkey
--      FOREIGN KEY (module_id) REFERENCES public.course_modules(id)
--      ON DELETE CASCADE;
