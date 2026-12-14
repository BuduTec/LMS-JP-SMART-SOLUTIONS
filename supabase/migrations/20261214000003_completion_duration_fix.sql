-- Post-migration debug fix (14 Dec 2026): 000002 already applied live,
-- so this redefines record_lesson_progress. Apply BEFORE merging PR #53.
-- Fixes: admin-truncated duration_minutes capping honest students at
-- 89.99% forever; capped-estimate percent sticking after duration set.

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
  v_enrolled boolean; v_credited numeric := 0; v_anchor timestamptz;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthorized'; END IF;
  IF p_rate IS NULL OR p_rate NOT IN (0.5,0.75,1,1.25,1.5,1.75,2) THEN
    RAISE EXCEPTION 'invalid rate';
  END IF;

  SELECT l.id, l.course_id, l.is_published, l.is_preview, l.type,
         l.video_youtube_id, l.video_duration_seconds, l.duration_minutes,
         c.instructor_id, m.is_published AS module_published
    INTO v_lesson
    FROM public.lessons l
    JOIN public.courses c ON c.id = l.course_id
    LEFT JOIN public.modules m ON m.id = l.module_id
   WHERE l.id = p_lesson_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'lesson not found'; END IF;

  SELECT EXISTS (SELECT 1 FROM public.profiles
                  WHERE id = v_uid AND is_active = false) INTO v_privileged;
  IF v_privileged THEN RAISE EXCEPTION 'unauthorized'; END IF;

  IF v_lesson.type <> 'video' AND v_lesson.video_youtube_id IS NULL THEN
    RAISE EXCEPTION 'not a video lesson';
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.enrolments e
      WHERE e.student_id=v_uid AND e.course_id=v_lesson.course_id
        AND e.is_active=true AND (e.expires_at IS NULL OR e.expires_at>now()))
    INTO v_enrolled;
  -- Staff preview (admin / the course's own instructor) is privileged only
  -- when NOT enrolled: an enrolled instructor is a student for completion
  -- and certificate purposes. Preview never mints a progress row, so staff
  -- watching cannot later satisfy the certificate lessons check.
  v_privileged := (public.is_admin() OR v_lesson.instructor_id = v_uid)
                  AND NOT v_enrolled;
  IF (NOT v_lesson.is_published OR NOT COALESCE(v_lesson.module_published, false))
     AND NOT v_privileged THEN
    RAISE EXCEPTION 'lesson not found';
  END IF;
  IF v_privileged THEN
    RETURN jsonb_build_object('skipped', true, 'coveragePercent', 0,
                              'completed', false, 'privileged', true);
  END IF;
  IF NOT v_enrolled THEN
    IF v_lesson.is_preview AND v_lesson.is_published
       AND COALESCE(v_lesson.module_published, false) THEN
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
    -- duration_minutes is rounded to the nearest minute, so reported
    -- seconds are only plausible within ~30s of it. Denominator floor is
    -- minutes*60-30: reporting a shorter duration cannot shrink it further
    -- (duration-rounding farm), while an honest 9:30 video in a
    -- 10-minute lesson still completes at 90% of 570s.
    -- Denominator never below admin minutes floor, and a larger reported
    -- duration only makes completion harder, so trust it upward: an
    -- admin-truncated duration_minutes (12 for a 12:40 video) must not
    -- cap an honest student below 90% forever.
    WHEN COALESCE(v_lesson.duration_minutes,0) > 0
      THEN GREATEST(v_lesson.duration_minutes*60-30, COALESCE(p_duration,0))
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
      -- last_beat_at is a credit-budget anchor, not the last beat time:
      -- it advances by credited wall-clock seconds (see below), so the
      -- +3s tolerance is a one-off allowance, not farmable per beat.
      -- Rapid forged beats push the anchor into the future and the
      -- allowance collapses to zero. No floor either.
      v_allowed := LEAST(v_allowed, GREATEST(0,
        EXTRACT(EPOCH FROM (now() - v_existing.last_beat_at)) * p_rate + 3));
    END IF;
    IF v_end - v_start > v_allowed THEN
      v_end := v_start + v_allowed;
    END IF;
    IF v_end > v_start THEN
      v_credited := v_end - v_start;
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
    ELSIF v_s <= v_cur_e + 0.1 THEN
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
    -- Percent derives from ranges + current denominator; a previously
    -- capped estimate (89.99) must not stick once admin sets duration.
    -- Completed rows stay completed regardless (below).
    v_coverage := GREATEST(v_coverage, COALESCE(v_existing.coverage_seconds, 0));
  END IF;
  IF COALESCE(v_lesson.video_duration_seconds,0) <= 0
     AND COALESCE(v_lesson.duration_minutes,0) <= 0
     AND NOT COALESCE(v_existing.completed,false) THEN
    v_percent := LEAST(v_percent, 89.99);
  END IF;
  v_completed := COALESCE(v_existing.completed, false) OR v_percent >= 90;
  IF v_completed AND v_percent < 90 THEN v_percent := 100; END IF;
  v_completed_at := CASE
    WHEN v_completed THEN COALESCE(v_existing.completed_at, now()) ELSE NULL END;
  -- Budget anchor: advance by credited wall-clock time, never behind now
  -- (idle gaps reset), possibly ahead of now (tolerance debt). A
  -- position-only beat (duplicate flush) must not move the anchor.
  IF v_credited > 0 THEN
    v_anchor := GREATEST(now(),
      COALESCE(v_existing.last_beat_at, now() - interval '35 seconds')
        + (v_credited / p_rate) * interval '1 second');
  ELSE
    v_anchor := v_existing.last_beat_at;  -- NULL on a brand-new row
  END IF;

  INSERT INTO public.lesson_progress AS lp
    (student_id, lesson_id, course_id, completed, completed_at,
     last_position_seconds, watch_duration_seconds,
     watched_ranges, coverage_seconds, coverage_percent, last_beat_at, updated_at)
  VALUES
    (v_uid, p_lesson_id, v_lesson.course_id, v_completed, v_completed_at,
     GREATEST(0, LEAST(COALESCE(p_position,0),
       CASE WHEN v_duration > 0 THEN v_duration ELSE 86400 END))::int,
     v_coverage::int, v_merged, v_coverage::int, v_percent, v_anchor, now())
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

