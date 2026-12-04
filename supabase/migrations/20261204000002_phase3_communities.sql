-- ============================================================
-- Academy 2.0 — Phase 3 communities (additive only)
-- Date: 4 December 2026
-- Preconditions (verified 4 Dec 2026):
--   * audit_logs EXISTS (id, user_id, action, resource_type,
--     resource_id, details jsonb, ip_address, created_at) — do NOT recreate.
--   * announcements EXISTS with correct RLS — do NOT recreate.
--   * notifications EXISTS (id, user_id, title, body, link, is_read,
--     created_at); only the webhook can INSERT via RLS, so all new
--     notification creation goes through the admin client (B3.13 fix).
--   * Helper functions is_admin(), is_enrolled(p_course_id),
--     is_instructor_or_admin(), update_updated_at() exist.
--   * question_options still has options_enrolled_read (H4) — the
--     policy is deliberately NOT dropped here. Two-step fix:
--     step 1 = get_assessment_questions() (below) + switch the
--     assessment-taking UI to it (code PR); step 2 = drop the policy
--     ONLY after the new UI is live in production (see the commented
--     block at the end of this file).
-- Rules: no DROP TABLE, no DROP COLUMN, no data deletion, no UPDATE
-- of existing rows except the single flag enable in step 8.
-- The 5 real courses are untouched (talk defaults OFF for all of them).
-- ============================================================

-- 1. Feature flag: communities_enabled (default OFF).
ALTER TABLE public.platform_settings
  ADD COLUMN communities_enabled BOOLEAN NOT NULL DEFAULT false;

-- 2. Talk toggle on courses: student discussion OFF by default.
--    Talk stays off unless an admin turns it on for that course.
ALTER TABLE public.courses
  ADD COLUMN talk_enabled BOOLEAN NOT NULL DEFAULT false;

-- 3. New tables.
CREATE TABLE public.community_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  is_pinned boolean NOT NULL DEFAULT false,
  is_locked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.community_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.community_moderators (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (course_id, user_id)
);

CREATE TABLE public.community_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid REFERENCES public.community_posts(id) ON DELETE CASCADE,
  reply_id uuid REFERENCES public.community_replies(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (post_id IS NOT NULL OR reply_id IS NOT NULL),
  CHECK (NOT (post_id IS NOT NULL AND reply_id IS NOT NULL))
);

-- Indexes for the list queries and FK lookups.
CREATE INDEX community_posts_course_idx
  ON public.community_posts (course_id, is_pinned DESC, created_at DESC);
CREATE INDEX community_replies_post_idx
  ON public.community_replies (post_id, created_at ASC);
CREATE INDEX community_moderators_course_idx
  ON public.community_moderators (course_id);
CREATE INDEX community_reports_post_idx
  ON public.community_reports (post_id);
CREATE INDEX community_reports_reply_idx
  ON public.community_reports (reply_id);

-- Keep updated_at fresh on edit.
CREATE TRIGGER community_posts_updated_at
  BEFORE UPDATE ON public.community_posts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER community_replies_updated_at
  BEFORE UPDATE ON public.community_replies
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- 4. Moderator helper: super_admin/admin, the course instructor,
--    or a manager added for that course. SECURITY DEFINER so its
--    internal read of community_moderators bypasses RLS (no recursion).
CREATE OR REPLACE FUNCTION public.is_course_moderator(p_course_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_admin()
      OR EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = p_course_id AND c.instructor_id = auth.uid()
      )
      OR EXISTS (
        SELECT 1 FROM public.community_moderators m
        WHERE m.course_id = p_course_id AND m.user_id = auth.uid()
      );
$$;

-- 5. H4 step 1 (function only): assessment questions + options
--    WITHOUT is_correct, for the assessment-taking UI. Access is
--    enforced inside the function (SECURITY DEFINER bypasses RLS):
--    admin, enrolled student, or the course instructor only.
--    Deliberately returns NO explanation (it can reveal answers).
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
SET search_path = public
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
    AND (
      is_admin()
      OR is_enrolled(a.course_id)
      OR EXISTS (
        SELECT 1 FROM public.courses c
        WHERE c.id = a.course_id AND c.instructor_id = auth.uid()
      )
    )
  GROUP BY q.id, q.question_text, q.question_type, q.marks, q.sort_order
  ORDER BY q.sort_order;
$$;

-- 6. Row Level Security.
ALTER TABLE public.community_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_moderators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_reports ENABLE ROW LEVEL SECURITY;

-- 6a. community_posts.
-- Read: enrolled members and moderators of that course only.
-- A signed-in non-member sees zero rows (no titles, no bodies).
DROP POLICY IF EXISTS posts_member_read ON public.community_posts;
CREATE POLICY posts_member_read ON public.community_posts FOR SELECT
  USING (is_enrolled(course_id) OR is_course_moderator(course_id));

-- Write: member AND talk on. Talk OFF blocks every post (students
-- and staff alike — staff use announcements while talk is off).
DROP POLICY IF EXISTS posts_member_insert ON public.community_posts;
CREATE POLICY posts_member_insert ON public.community_posts FOR INSERT
  WITH CHECK (
    (is_enrolled(course_id) OR is_course_moderator(course_id))
    AND EXISTS (
      SELECT 1 FROM public.courses c
      WHERE c.id = course_id AND c.talk_enabled = true
    )
  );

-- Moderate: pin / lock (and any edit) by moderators of the course.
DROP POLICY IF EXISTS posts_moderator_update ON public.community_posts;
CREATE POLICY posts_moderator_update ON public.community_posts FOR UPDATE
  USING (is_course_moderator(course_id))
  WITH CHECK (is_course_moderator(course_id));

-- Delete: the author, or a moderator of the course.
DROP POLICY IF EXISTS posts_delete ON public.community_posts;
CREATE POLICY posts_delete ON public.community_posts FOR DELETE
  USING (author_id = auth.uid() OR is_course_moderator(course_id));

-- 6b. community_replies.
-- Read: members and moderators of the parent post's course only.
DROP POLICY IF EXISTS replies_member_read ON public.community_replies;
CREATE POLICY replies_member_read ON public.community_replies FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.community_posts p
      WHERE p.id = post_id
        AND (is_enrolled(p.course_id) OR is_course_moderator(p.course_id))
    )
  );

-- Write: member AND talk on AND parent post not locked.
DROP POLICY IF EXISTS replies_member_insert ON public.community_replies;
CREATE POLICY replies_member_insert ON public.community_replies FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.community_posts p
      JOIN public.courses c ON c.id = p.course_id
      WHERE p.id = post_id
        AND p.is_locked = false
        AND c.talk_enabled = true
        AND (is_enrolled(p.course_id) OR is_course_moderator(p.course_id))
    )
  );

-- Delete: the author, or a moderator of the parent post's course.
-- (No UPDATE policy: replies cannot be edited.)
DROP POLICY IF EXISTS replies_delete ON public.community_replies;
CREATE POLICY replies_delete ON public.community_replies FOR DELETE
  USING (
    author_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.community_posts p
      WHERE p.id = post_id AND is_course_moderator(p.course_id)
    )
  );

-- 6c. community_moderators (the manager list).
-- Read: admins and the course instructor only (never a member list
-- for ordinary students).
DROP POLICY IF EXISTS moderators_admin_instructor_read ON public.community_moderators;
CREATE POLICY moderators_admin_instructor_read ON public.community_moderators FOR SELECT
  USING (
    is_admin()
    OR EXISTS (
      SELECT 1 FROM public.courses c
      WHERE c.id = course_id AND c.instructor_id = auth.uid()
    )
  );

-- Add / remove managers: admins only (super_admin adds managers).
DROP POLICY IF EXISTS moderators_admin_insert ON public.community_moderators;
CREATE POLICY moderators_admin_insert ON public.community_moderators FOR INSERT
  WITH CHECK (is_admin());
DROP POLICY IF EXISTS moderators_admin_delete ON public.community_moderators;
CREATE POLICY moderators_admin_delete ON public.community_moderators FOR DELETE
  USING (is_admin());

-- 6d. community_reports.
-- Report: an enrolled member of the reported content's course.
DROP POLICY IF EXISTS reports_member_insert ON public.community_reports;
CREATE POLICY reports_member_insert ON public.community_reports FOR INSERT
  WITH CHECK (
    reporter_id = auth.uid()
    AND (
      (post_id IS NOT NULL AND reply_id IS NULL
       AND EXISTS (
         SELECT 1 FROM public.community_posts p
         WHERE p.id = post_id
           AND (is_enrolled(p.course_id) OR is_course_moderator(p.course_id))
       ))
      OR
      (reply_id IS NOT NULL AND post_id IS NULL
       AND EXISTS (
         SELECT 1
         FROM public.community_replies r
         JOIN public.community_posts p ON p.id = r.post_id
         WHERE r.id = reply_id
           AND (is_enrolled(p.course_id) OR is_course_moderator(p.course_id))
       ))
    )
  );

-- Read reports: admins and moderators of the reported content's course.
DROP POLICY IF EXISTS reports_moderator_read ON public.community_reports;
CREATE POLICY reports_moderator_read ON public.community_reports FOR SELECT
  USING (
    is_admin()
    OR (post_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.community_posts p
      WHERE p.id = post_id AND is_course_moderator(p.course_id)
    ))
    OR (reply_id IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.community_replies r
      JOIN public.community_posts p ON p.id = r.post_id
      WHERE r.id = reply_id AND is_course_moderator(p.course_id)
    ))
  );

-- Resolve (delete) a report: admins only.
DROP POLICY IF EXISTS reports_admin_delete ON public.community_reports;
CREATE POLICY reports_admin_delete ON public.community_reports FOR DELETE
  USING (is_admin());

-- 7. H4 step 2 — DO NOT RUN YET.
-- Run ONLY after the assessment-taking UI has been switched to
-- get_assessment_questions() AND that code is live in production.
-- Dropping it earlier breaks assessments for students.
--   DROP POLICY IF EXISTS options_enrolled_read ON public.question_options;

-- 8. Enable the community surface (the code PR gates on this flag).
UPDATE public.platform_settings SET communities_enabled = true WHERE id = 1;

-- ============================================================
-- ROLLBACK (safe while the community tables are empty and the
-- assessment UI still reads question_options directly):
--   DROP POLICY ... (all policies above, in reverse order);
--   DROP FUNCTION public.get_assessment_questions(uuid);
--   DROP FUNCTION public.is_course_moderator(uuid);
--   DROP TABLE public.community_reports, public.community_moderators,
--     public.community_replies, public.community_posts;
--   ALTER TABLE public.courses DROP COLUMN talk_enabled;
--   ALTER TABLE public.platform_settings DROP COLUMN communities_enabled;
--   UPDATE public.platform_settings SET communities_enabled = false
--     WHERE id = 1;  (only if step 8 ran)
-- Once real posts/replies exist, dropping the tables deletes them —
-- roll back by closing the code PR instead, not by dropping tables.
-- ============================================================
