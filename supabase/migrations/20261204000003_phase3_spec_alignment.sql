-- ============================================================
-- Academy 2.0 — Phase 3 spec alignment (additive only)
-- Date: 4 December 2026
-- Governs: community-technical-spec-2026-12-04.md (§1-18), which
-- overrides Phase 0 plan §E where they differ.
-- Preconditions (verified 4 Dec 2026):
--   * Phase 3 migration 20261204000002 already applied live
--     (community_posts/replies/moderators/reports, talk_enabled,
--     communities_enabled=true, is_course_moderator(),
--     get_assessment_questions()).
--   * announcements EXISTS (id, author_id, title, body, course_id,
--     is_global, published_at, created_at) with policies
--     announcements_admin_write (ALL, is_instructor_or_admin()) and
--     announcements_read (SELECT, global OR admin OR enrolled).
--     BOTH policies are rewritten below (spec §2.2/§2.3/§4):
--     instructors may NOT publish announcements; global reads
--     require an eligible purchase.
--   * notifications EXISTS (id, user_id, title, body, link, is_read,
--     created_at); only admin INSERT via RLS.
--   * payment_status enum: pending/successful/failed/refunded.
--     enrolments lifecycle is is_active + expires_at + payment_id;
--     there is NO status column and NO code path that revokes an
--     enrolment or processes a refund today (audit 4 Dec 2026).
--   * expires_at is NOT enforced anywhere in the platform today
--     (is_enrolled() checks is_active only). This migration does NOT
--     invent expiry enforcement; eligibility follows is_active, the
--     enforced rule. The expires_at gap is a documented platform issue.
-- Rules: no DROP TABLE, no DROP COLUMN, no data deletion, no UPDATE
-- of existing rows (policies/functions only).
-- ============================================================

-- 1. Announcement eligibility helper (spec §2.2, derived from the
--    verified enrolment architecture — do NOT invent statuses):
--    a user is eligible for General Academy Announcements iff they
--    hold at least one ACTIVE enrolment. That covers successful
--    purchases (webhook-created, payment_id set), manual enrolments
--    and complimentary enrolments (admin-created, payment_id NULL).
--    Refunded/revoked access (is_active=false) loses eligibility.
--    There is no Academy-wide grant mechanism in the platform today;
--    none is invented here.
CREATE OR REPLACE FUNCTION public.has_active_enrolment()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.enrolments
    WHERE student_id = auth.uid() AND is_active = true
  );
$$;

-- 2. Announcements: pin + archive (spec §2.4).
--    Draft = published_at IS NULL. Publish = set published_at.
--    Scheduled = published_at in the future (visible only once
--    published_at <= now()). Archived = hidden from the student feed
--    by default, never deleted, visible to admins.
ALTER TABLE public.announcements
  ADD COLUMN is_pinned BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.announcements
  ADD COLUMN is_archived BOOLEAN NOT NULL DEFAULT false;

-- 3. Announcement read tracking (spec §2.5): one row per
--    (announcement, student); read status is individual.
CREATE TABLE public.announcement_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id uuid NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (announcement_id, user_id)
);
CREATE INDEX announcement_reads_user_idx
  ON public.announcement_reads (user_id, read_at DESC);
CREATE INDEX announcement_reads_announcement_idx
  ON public.announcement_reads (announcement_id);

-- 4. Discussion features (spec §3.4/§3.5/§3.6).
--    Answered status + accepted answer.
ALTER TABLE public.community_posts
  ADD COLUMN is_answered BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.community_posts
  ADD COLUMN accepted_reply_id uuid REFERENCES public.community_replies(id) ON DELETE SET NULL;
--    Soft delete (moderation remove is restorable; history preserved).
ALTER TABLE public.community_posts
  ADD COLUMN deleted_at timestamptz NULL;
ALTER TABLE public.community_replies
  ADD COLUMN deleted_at timestamptz NULL;
--    Threaded replies, one level (spec §3.4: nesting limit).
ALTER TABLE public.community_replies
  ADD COLUMN parent_reply_id uuid REFERENCES public.community_replies(id) ON DELETE CASCADE;

-- 5. Notification reliability (spec §5.4): dedup key. Deterministic
--    event keys (e.g. 'post:<postId>:staff', 'announcement:<id>:<userId>')
--    + ON CONFLICT DO NOTHING prevent duplicate notifications on retry.
--    Delivery status beyond the in-app insert is out of scope until
--    email is wired (follow-up); the in-app row IS the record.
ALTER TABLE public.notifications
  ADD COLUMN event_key text NULL;
CREATE UNIQUE INDEX notifications_user_event_key
  ON public.notifications (user_id, event_key)
  WHERE event_key IS NOT NULL;

-- 6. Notification preferences, minimal (spec §5.3). Admin/security
--    notices bypass preferences (platform policy). Muting a single
--    discussion is deferred (follow-up).
CREATE TABLE public.notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  notify_on_reply boolean NOT NULL DEFAULT true,
  notify_on_announcement boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER notification_preferences_updated_at
  BEFORE UPDATE ON public.notification_preferences
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- 7. Author edits (spec §3.3/§3.6) via SECURITY DEFINER functions so
--    the database enforces authorship AND the column restriction
--    (title/body only — an author can never set is_pinned/is_locked/
--    is_answered through these). Editing is allowed after replies
--    exist and on locked posts (lock blocks replies, not edits);
--    deleted content cannot be edited. updated_at marks "Edited".
CREATE OR REPLACE FUNCTION public.edit_own_post(p_post_id uuid, p_title text, p_body text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.community_posts
  SET title = p_title, body = p_body, updated_at = now()
  WHERE id = p_post_id AND author_id = auth.uid() AND deleted_at IS NULL;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_own_reply(p_reply_id uuid, p_body text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.community_replies
  SET body = p_body, updated_at = now()
  WHERE id = p_reply_id AND author_id = auth.uid() AND deleted_at IS NULL;
  RETURN FOUND;
END;
$$;

-- 8. Soft delete + restore (spec §3.6/§8.3) via SECURITY DEFINER
--    functions: the author or a moderator may remove; only a
--    moderator may restore. History and moderation audit are preserved
--    (removal is a timestamp, not a row delete).
CREATE OR REPLACE FUNCTION public.soft_delete_post(p_post_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course_id uuid;
  v_author_id uuid;
BEGIN
  SELECT course_id, author_id INTO v_course_id, v_author_id
  FROM public.community_posts WHERE id = p_post_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_author_id <> auth.uid() AND NOT is_course_moderator(v_course_id) THEN
    RETURN false;
  END IF;
  UPDATE public.community_posts SET deleted_at = now() WHERE id = p_post_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_post(p_post_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course_id uuid;
BEGIN
  SELECT course_id INTO v_course_id
  FROM public.community_posts WHERE id = p_post_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT is_course_moderator(v_course_id) THEN RETURN false; END IF;
  UPDATE public.community_posts SET deleted_at = NULL WHERE id = p_post_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.soft_delete_reply(p_reply_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course_id uuid;
  v_author_id uuid;
BEGIN
  SELECT p.course_id, r.author_id INTO v_course_id, v_author_id
  FROM public.community_replies r
  JOIN public.community_posts p ON p.id = r.post_id
  WHERE r.id = p_reply_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF v_author_id <> auth.uid() AND NOT is_course_moderator(v_course_id) THEN
    RETURN false;
  END IF;
  UPDATE public.community_replies SET deleted_at = now() WHERE id = p_reply_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_reply(p_reply_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_course_id uuid;
BEGIN
  SELECT p.course_id INTO v_course_id
  FROM public.community_replies r
  JOIN public.community_posts p ON p.id = r.post_id
  WHERE r.id = p_reply_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT is_course_moderator(v_course_id) THEN RETURN false; END IF;
  UPDATE public.community_replies SET deleted_at = NULL WHERE id = p_reply_id;
  RETURN true;
END;
$$;

-- 9. Row Level Security for the new tables.
ALTER TABLE public.announcement_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;

-- Read tracking: own rows + admins (for read statistics, spec §8.1).
DROP POLICY IF EXISTS announcement_reads_own ON public.announcement_reads;
CREATE POLICY announcement_reads_own ON public.announcement_reads FOR SELECT
  USING (user_id = auth.uid() OR is_admin());
DROP POLICY IF EXISTS announcement_reads_own_insert ON public.announcement_reads;
CREATE POLICY announcement_reads_own_insert ON public.announcement_reads FOR INSERT
  WITH CHECK (user_id = auth.uid());

-- Preferences: own rows only (+ admin read).
DROP POLICY IF EXISTS notification_prefs_own ON public.notification_preferences;
CREATE POLICY notification_prefs_own ON public.notification_preferences FOR SELECT
  USING (user_id = auth.uid() OR is_admin());
DROP POLICY IF EXISTS notification_prefs_own_insert ON public.notification_preferences;
CREATE POLICY notification_prefs_own_insert ON public.notification_preferences FOR INSERT
  WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS notification_prefs_own_update ON public.notification_preferences;
CREATE POLICY notification_prefs_own_update ON public.notification_preferences FOR UPDATE
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- 10. Announcements policies rewritten (spec §2.2/§2.3/§4).
--     Staff (admins + course moderators) see every row, including
--     drafts, scheduled and archived ones.
--     Students see published rows only (published_at <= now());
--     global rows only if eligible (instructor, or >=1 active
--     enrolment); course rows only if enrolled in that course.
--     Archived rows stay readable under the same audience rules
--     (the app hides them by default; a toggle reveals them).
DROP POLICY IF EXISTS announcements_admin_write ON public.announcements;
DROP POLICY IF EXISTS announcements_read ON public.announcements;

DROP POLICY IF EXISTS announcements_staff_read ON public.announcements;
CREATE POLICY announcements_staff_read ON public.announcements FOR SELECT
  USING (is_admin() OR is_course_moderator(course_id));

DROP POLICY IF EXISTS announcements_eligible_read ON public.announcements;
CREATE POLICY announcements_eligible_read ON public.announcements FOR SELECT
  USING (
    published_at IS NOT NULL
    AND published_at <= now()
    AND (
      (is_global = true AND (is_instructor_or_admin() OR has_active_enrolment()))
      OR (course_id IS NOT NULL AND is_enrolled(course_id))
    )
  );

--     Publishing, global: super_admin/admin ONLY (spec §4:
--     instructors have no general-announcement permission by default;
--     community managers publish course announcements only).
DROP POLICY IF EXISTS announcements_global_write ON public.announcements;
CREATE POLICY announcements_global_write ON public.announcements FOR ALL
  USING (is_admin() AND is_global = true)
  WITH CHECK (is_admin() AND is_global = true);

--     Publishing, course-scoped: super_admin/admin, or a community
--     manager explicitly authorised for that course (a
--     community_moderators row IS the authorisation, spec §4.3).
--     Instructors may NOT publish announcements by default (spec §4.4).
DROP POLICY IF EXISTS announcements_course_write ON public.announcements;
CREATE POLICY announcements_course_write ON public.announcements FOR ALL
  USING (is_global = false AND course_id IS NOT NULL AND is_course_moderator(course_id))
  WITH CHECK (is_global = false AND course_id IS NOT NULL AND is_course_moderator(course_id));

-- 11. Community posts/replies policies: soft-delete visibility +
--     archived-course posting block (spec §3.6/§9).
--     Non-moderators never see deleted rows; moderators see them
--     (to restore). Posting is disabled when the course is archived
--     (history stays readable; archiving destroys nothing).
DROP POLICY IF EXISTS posts_member_read ON public.community_posts;
CREATE POLICY posts_member_read ON public.community_posts FOR SELECT
  USING (
    (is_enrolled(course_id) OR is_course_moderator(course_id))
    AND (deleted_at IS NULL OR is_course_moderator(course_id))
  );

DROP POLICY IF EXISTS posts_member_insert ON public.community_posts;
CREATE POLICY posts_member_insert ON public.community_posts FOR INSERT
  WITH CHECK (
    (is_enrolled(course_id) OR is_course_moderator(course_id))
    AND EXISTS (
      SELECT 1 FROM public.courses c
      WHERE c.id = course_id AND c.talk_enabled = true AND c.status <> 'archived'
    )
  );

DROP POLICY IF EXISTS replies_member_read ON public.community_replies;
CREATE POLICY replies_member_read ON public.community_replies FOR SELECT
  USING (
    (
      deleted_at IS NULL
      AND EXISTS (
        SELECT 1 FROM public.community_posts p
        WHERE p.id = post_id
          AND p.deleted_at IS NULL
          AND (is_enrolled(p.course_id) OR is_course_moderator(p.course_id))
      )
    )
    OR EXISTS (
      SELECT 1 FROM public.community_posts p
      WHERE p.id = post_id AND is_course_moderator(p.course_id)
    )
  );

DROP POLICY IF EXISTS replies_member_insert ON public.community_replies;
CREATE POLICY replies_member_insert ON public.community_replies FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.community_posts p
      JOIN public.courses c ON c.id = p.course_id
      WHERE p.id = post_id
        AND p.is_locked = false
        AND c.talk_enabled = true
        AND c.status <> 'archived'
        AND (is_enrolled(p.course_id) OR is_course_moderator(p.course_id))
    )
  );

-- ============================================================
-- ROLLBACK (safe while the new columns/tables are empty):
--   DROP POLICY ... (all policies above, in reverse order);
--   re-create announcements_admin_write + announcements_read
--   (definitions in migration 20261204000002's predecessor state:
--   admin_write ALL is_instructor_or_admin(); read SELECT global
--   OR admin OR enrolled);
--   DROP FUNCTION edit_own_post/edit_own_reply/soft_delete_post/
--     restore_post/soft_delete_reply/restore_reply/has_active_enrolment();
--   DROP TABLE announcement_reads, notification_preferences;
--   ALTER TABLE notifications DROP COLUMN event_key;
--   ALTER TABLE community_posts DROP COLUMN is_answered,
--     DROP COLUMN accepted_reply_id, DROP COLUMN deleted_at;
--   ALTER TABLE community_replies DROP COLUMN deleted_at,
--     DROP COLUMN parent_reply_id;
--   ALTER TABLE announcements DROP COLUMN is_pinned,
--     DROP COLUMN is_archived;
-- Once real read-tracking/preference/answer data exists, roll back
-- by closing the code PR instead of dropping columns.
-- ============================================================
