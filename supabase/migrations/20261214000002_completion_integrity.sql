-- Completion integrity (14 Dec 2026): unique watched coverage, 90% auto-complete.
-- Apply BEFORE deploying the accompanying code (progress route calls the RPC).
-- Grandfathers existing completed rows; never revokes completion/certificates.

ALTER TABLE public.lesson_progress
  ADD COLUMN IF NOT EXISTS watched_ranges jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS coverage_seconds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS coverage_percent numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_beat_at timestamptz;

-- Backfill: completed rows are grandfathered at 100%.
UPDATE public.lesson_progress lp
SET coverage_percent = 100,
    coverage_seconds = COALESCE(l.video_duration_seconds, lp.coverage_seconds),
    watched_ranges = CASE
      WHEN COALESCE(l.video_duration_seconds, 0) > 0
        THEN jsonb_build_array(jsonb_build_array(0, l.video_duration_seconds))
      ELSE lp.watched_ranges END
FROM public.lessons l
WHERE l.id = lp.lesson_id AND lp.completed = true AND lp.coverage_percent < 100;

-- Backfill incomplete rows with approximate prior credit [0, min(position, watch)],
-- capped below the completion threshold so nobody auto-completes from estimates.
UPDATE public.lesson_progress lp
SET watched_ranges = jsonb_build_array(jsonb_build_array(0, credit.seconds)),
    coverage_seconds = credit.seconds,
    coverage_percent = CASE WHEN COALESCE(l.video_duration_seconds,0) > 0
      THEN LEAST(89.99, round(100.0 * credit.seconds / l.video_duration_seconds, 2))
      ELSE 0 END
FROM public.lessons l,
LATERAL (SELECT LEAST(COALESCE(lp.last_position_seconds,0),
                      COALESCE(lp.watch_duration_seconds,0)) AS seconds) credit
WHERE l.id = lp.lesson_id AND lp.completed = false
  AND credit.seconds > 0 AND lp.watched_ranges = '[]'::jsonb;

-- Students must not write progress directly (they could set completed/coverage
-- via PostgREST under the old own-write policies). Writes go through the
-- SECURITY DEFINER RPC below; SELECT own + admin policies remain.
DROP POLICY IF EXISTS "progress_own_write" ON public.lesson_progress;
DROP POLICY IF EXISTS "progress_own_update" ON public.lesson_progress;

CREATE OR REPLACE FUNCTION public.record_lesson_progress(
  p_lesson_id uuid,
  p_segment_start numeric DEFAULT NULL,
  p_segment_end numeric DEFAULT NULL,
  p_rate numeric DEFAULT 1,
  p_position numeric DEFAULT 0,
  p_duration numeric DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_lesson record;
  v_privileged boolean;
  v_duration numeric;
  v_start numeric; v_end numeric; v_allowed numeric;
  v_existing record;
  v_ranges jsonb := '[]'::jsonb;
  v_merged jsonb := '[]'::jsonb;
  v_elem jsonb; v_s numeric; v_e numeric;
  v_cur_s numeric := NULL; v_cur_e numeric := NULL;
  v_coverage numeric := 0; v_percent numeric := 0;
  v_completed boolean; v_completed_at timestamptz;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_rate IS NULL OR p_rate NOT IN (0.5,0.75,1,1.25,1.5,1.75,2) THEN
    RAISE EXCEPTION 'invalid rate';
  END IF;

  SELECT l.id, l.course_id, l.is_published, l.is_preview,
         l.video_duration_seconds, l.duration_minutes, c.instructor_id
    INTO v_lesson
    FROM public.lessons l JOIN public.courses c ON c.id = l.course_id
   WHERE l.id = p_lesson_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'lesson not found'; END IF;

  SELECT EXISTS (SELECT 1 FROM public.profiles
                  WHERE id = v_uid AND is_active = false) INTO v_privileged;
  IF v_privileged THEN RAISE EXCEPTION 'unauthorized'; END IF;

  v_privileged := public.is_admin() OR v_lesson.instructor_id = v_uid;
  IF NOT v_lesson.is_published AND NOT v_privileged THEN
    RAISE EXCEPTION 'lesson not found';
  END IF;
  IF NOT v_privileged AND NOT EXISTS (SELECT 1 FROM public.enrolments e
      WHERE e.student_id=v_uid AND e.course_id=v_lesson.course_id
        AND e.is_active=true AND (e.expires_at IS NULL OR e.expires_at>now())) THEN
    IF v_lesson.is_preview THEN
      RETURN jsonb_build_object('skipped', true, 'coveragePercent', 0, 'completed', false);
    END IF;
    RAISE EXCEPTION 'enrolment required';
  END IF;

  -- Server-known duration wins; reported duration only as fallback, sanity-capped.
  -- Client-reported duration is NEVER trusted for completion: a tampered
  -- first beat could report 15s for a 1-hour lesson. Server duration only
  -- (exact seconds, else admin duration_minutes). No server duration =>
  -- coverage tracked but percent capped below 90 until admin sets duration.
  v_duration := CASE
    WHEN COALESCE(v_lesson.video_duration_seconds,0) > 0 THEN v_lesson.video_duration_seconds
    -- duration_minutes is rounded, so accept reported seconds only near it
    WHEN COALESCE(v_lesson.duration_minutes,0) > 0
         AND p_duration BETWEEN GREATEST(15, v_lesson.duration_minutes*60-90)
                            AND v_lesson.duration_minutes*60+90 THEN p_duration
    WHEN COALESCE(v_lesson.duration_minutes,0) > 0 THEN v_lesson.duration_minutes * 60
    WHEN p_duration >= 15 AND p_duration <= 86400 THEN p_duration
    ELSE 0 END;

  SELECT * INTO v_existing FROM public.lesson_progress
   WHERE student_id = v_uid AND lesson_id = p_lesson_id FOR UPDATE;
  IF FOUND THEN v_ranges := COALESCE(v_existing.watched_ranges, '[]'::jsonb); END IF;

  -- Validate + clamp the watched segment. Per-beat cap and wall-clock cap stop
  -- scrub-to-end / forged huge segments; replayed beats merge to no extra credit.
  IF p_segment_start IS NOT NULL AND p_segment_end IS NOT NULL
     AND v_duration > 0 AND p_segment_end > p_segment_start THEN
    v_start := GREATEST(0, LEAST(p_segment_start, v_duration));
    v_end := GREATEST(0, LEAST(p_segment_end, v_duration));
    v_allowed := 35 * p_rate;  -- heartbeat is ~10s; generous first-beat allowance
    IF FOUND AND v_existing.last_beat_at IS NOT NULL THEN
      -- No floor: a 20s floor let rapid forged beats farm 20-40s each.
      v_allowed := LEAST(v_allowed,
        EXTRACT(EPOCH FROM (now() - v_existing.last_beat_at)) * p_rate + 3);
    END IF;
    IF v_end - v_start > v_allowed THEN
      v_end := v_start + v_allowed;
    END IF;
    IF v_end > v_start THEN
      v_ranges := v_ranges || jsonb_build_array(jsonb_build_array(v_start, v_end));
    END IF;
  END IF;

  -- Merge overlapping/adjacent ranges (sorted by start).
  FOR v_elem IN
    SELECT value FROM jsonb_array_elements(v_ranges)
     ORDER BY (value->>0)::numeric, (value->>1)::numeric
  LOOP
    v_s := (v_elem->>0)::numeric; v_e := (v_elem->>1)::numeric;
    IF v_cur_s IS NULL THEN
      v_cur_s := v_s; v_cur_e := v_e;
    ELSIF v_s <= v_cur_e + 1 THEN
      v_cur_e := GREATEST(v_cur_e, v_e);
    ELSE
      v_merged := v_merged || jsonb_build_array(jsonb_build_array(v_cur_s, v_cur_e));
      v_coverage := v_coverage + (v_cur_e - v_cur_s);
      v_cur_s := v_s; v_cur_e := v_e;
    END IF;
  END LOOP;
  IF v_cur_s IS NOT NULL THEN
    v_merged := v_merged || jsonb_build_array(jsonb_build_array(v_cur_s, v_cur_e));
    v_coverage := v_coverage + (v_cur_e - v_cur_s);
  END IF;

  IF v_duration > 0 THEN
    v_percent := LEAST(100, round(100.0 * v_coverage / v_duration, 2));
  END IF;
  -- Monotonic: coverage/completion never decrease; grandfathered rows stay.
  IF FOUND THEN
    v_percent := GREATEST(v_percent, COALESCE(v_existing.coverage_percent, 0));
    v_coverage := GREATEST(v_coverage, COALESCE(v_existing.coverage_seconds, 0));
  END IF;
  IF COALESCE(v_lesson.video_duration_seconds,0) <= 0
     AND (COALESCE(v_lesson.duration_minutes,0) <= 0
          OR p_duration NOT BETWEEN GREATEST(15, v_lesson.duration_minutes*60-90)
                                AND v_lesson.duration_minutes*60+90)
     AND NOT COALESCE(v_existing.completed,false) THEN
    v_percent := LEAST(v_percent, 89.99);
  END IF;
  v_completed := COALESCE(v_existing.completed, false) OR v_percent >= 90;
  IF v_completed AND v_percent < 90 THEN v_percent := 100; END IF;
  v_completed_at := CASE
    WHEN v_completed THEN COALESCE(v_existing.completed_at, now()) ELSE NULL END;

  INSERT INTO public.lesson_progress AS lp
    (student_id, lesson_id, course_id, completed, completed_at,
     last_position_seconds, watch_duration_seconds,
     watched_ranges, coverage_seconds, coverage_percent, last_beat_at, updated_at)
  VALUES
    (v_uid, p_lesson_id, v_lesson.course_id, v_completed, v_completed_at,
     GREATEST(0, LEAST(COALESCE(p_position,0),
       CASE WHEN v_duration > 0 THEN v_duration ELSE 86400 END))::int,
     v_coverage::int, v_merged, v_coverage::int, v_percent, now(), now())
  ON CONFLICT (student_id, lesson_id) DO UPDATE SET
    course_id = EXCLUDED.course_id,
    completed = EXCLUDED.completed,
    completed_at = EXCLUDED.completed_at,
    last_position_seconds = EXCLUDED.last_position_seconds,
    watch_duration_seconds = EXCLUDED.watch_duration_seconds,
    watched_ranges = EXCLUDED.watched_ranges,
    coverage_seconds = EXCLUDED.coverage_seconds,
    coverage_percent = EXCLUDED.coverage_percent,
    last_beat_at = EXCLUDED.last_beat_at,
    updated_at = EXCLUDED.updated_at;

  RETURN jsonb_build_object(
    'coveragePercent', v_percent, 'coverageSeconds', v_coverage::int,
    'completed', v_completed, 'courseId', v_lesson.course_id,
    'privileged', v_privileged);
END $$;

REVOKE ALL ON FUNCTION public.record_lesson_progress(uuid,numeric,numeric,numeric,numeric,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_lesson_progress(uuid,numeric,numeric,numeric,numeric,numeric) TO authenticated;

-- Admin override for edge cases (audited by caller via audit_logs insert in app code
-- is not possible for service-role-only table from SQL; record reason in completed_at
-- flow is left to admin UI follow-up — function itself is admin-gated).
CREATE OR REPLACE FUNCTION public.admin_mark_lesson_complete(
  p_student_id uuid, p_lesson_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_course uuid; v_duration int;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'unauthorized'; END IF;
  SELECT course_id, video_duration_seconds INTO v_course, v_duration
    FROM public.lessons WHERE id = p_lesson_id;
  IF v_course IS NULL THEN RAISE EXCEPTION 'lesson not found'; END IF;
  INSERT INTO public.lesson_progress
    (student_id, lesson_id, course_id, completed, completed_at,
     coverage_seconds, coverage_percent, updated_at)
  VALUES (p_student_id, p_lesson_id, v_course, true, now(),
          COALESCE(v_duration,0), 100, now())
  ON CONFLICT (student_id, lesson_id) DO UPDATE SET
    completed = true, completed_at = COALESCE(lesson_progress.completed_at, now()),
    coverage_percent = 100, updated_at = now();
  RETURN jsonb_build_object('completed', true, 'courseId', v_course);
END $$;
REVOKE ALL ON FUNCTION public.admin_mark_lesson_complete(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_lesson_complete(uuid,uuid) TO authenticated;

-- Non-video lessons (text/resource/pdf) keep explicit completion, server-gated:
-- video lessons are rejected here so the button can never bypass coverage.
CREATE OR REPLACE FUNCTION public.complete_non_video_lesson(p_lesson_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := auth.uid(); v_lesson record; v_privileged boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthorized'; END IF;
  SELECT l.course_id, l.is_published, l.type, l.video_youtube_id, c.instructor_id
    INTO v_lesson FROM public.lessons l
    JOIN public.courses c ON c.id = l.course_id WHERE l.id = p_lesson_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'lesson not found'; END IF;
  IF v_lesson.type = 'video' OR v_lesson.video_youtube_id IS NOT NULL THEN
    RAISE EXCEPTION 'video lessons complete by watching';
  END IF;
  v_privileged := public.is_admin() OR v_lesson.instructor_id = v_uid;
  IF NOT v_lesson.is_published AND NOT v_privileged THEN
    RAISE EXCEPTION 'lesson not found';
  END IF;
  IF NOT v_privileged AND NOT EXISTS (SELECT 1 FROM public.enrolments e
      WHERE e.student_id=v_uid AND e.course_id=v_lesson.course_id
        AND e.is_active=true AND (e.expires_at IS NULL OR e.expires_at>now())) THEN
    RAISE EXCEPTION 'enrolment required';
  END IF;
  INSERT INTO public.lesson_progress
    (student_id, lesson_id, course_id, completed, completed_at, coverage_percent, updated_at)
  VALUES (v_uid, p_lesson_id, v_lesson.course_id, true, now(), 100, now())
  ON CONFLICT (student_id, lesson_id) DO UPDATE SET
    completed = true,
    completed_at = COALESCE(lesson_progress.completed_at, now()),
    coverage_percent = 100, updated_at = now();
  RETURN jsonb_build_object('completed', true, 'courseId', v_lesson.course_id,
                            'privileged', v_privileged);
END $$;
REVOKE ALL ON FUNCTION public.complete_non_video_lesson(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_non_video_lesson(uuid) TO authenticated;
