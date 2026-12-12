import { type NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { notExpiredFilter } from '@/lib/enrolments';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_VIDEO_SECONDS = 86_400; // 24 hours sanity cap

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const lessonId = typeof body.lessonId === 'string' ? body.lessonId.trim() : '';
  if (!UUID_RE.test(lessonId)) {
    return NextResponse.json({ error: 'Valid lessonId is required' }, { status: 400 });
  }

  const rawPos = body.positionSeconds ?? 0;
  const rawDur = body.durationSeconds ?? 0;
  if (
    typeof rawPos !== 'number' ||
    !Number.isFinite(rawPos) ||
    rawPos < 0 ||
    rawPos > MAX_VIDEO_SECONDS ||
    typeof rawDur !== 'number' ||
    !Number.isFinite(rawDur) ||
    rawDur < 0 ||
    rawDur > MAX_VIDEO_SECONDS
  ) {
    return NextResponse.json(
      { error: 'positionSeconds and durationSeconds must be valid non-negative numbers' },
      { status: 400 }
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();

  if (profile?.is_active === false) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { data: lesson, error: lessonError } = await supabase
    .from('lessons')
    .select('id, course_id, is_published, is_preview, video_duration_seconds')
    .eq('id', lessonId)
    .maybeSingle();

  if (lessonError || !lesson || !lesson.course_id) {
    return NextResponse.json({ error: 'Lesson not found' }, { status: 404 });
  }

  let isPrivileged =
    profile?.role === 'admin' || profile?.role === 'super_admin';
  if (!isPrivileged && profile?.role === 'instructor') {
    // Instructor exemption is scoped to their own course, matching
    // RLS progress_own_write — a non-own instructor must not pass the
    // route only to fail the upsert with a raw RLS error.
    const { data: course } = await supabase
      .from('courses')
      .select('instructor_id')
      .eq('id', lesson.course_id)
      .maybeSingle();
    isPrivileged = course?.instructor_id === user.id;
  }

  if (!lesson.is_published && !isPrivileged) {
    return NextResponse.json({ error: 'Lesson not found' }, { status: 404 });
  }

  if (!isPrivileged) {
    const { data: enrolment } = await supabase
      .from('enrolments')
      .select('id')
      .eq('student_id', user.id)
      .eq('course_id', lesson.course_id)
      .eq('is_active', true)
      .or(notExpiredFilter())
      .maybeSingle();

    if (!enrolment) {
      if (lesson.is_preview) {
        return NextResponse.json({ success: true, skipped: true });
      }
      return NextResponse.json(
        { error: 'Active enrolment required to record lesson progress' },
        { status: 403 }
      );
    }
  }

  // Clamp position to the real video length when known.
  const videoDuration =
    typeof lesson.video_duration_seconds === 'number' &&
    lesson.video_duration_seconds > 0
      ? lesson.video_duration_seconds
      : null;
  const positionSeconds = Math.round(
    videoDuration ? Math.min(rawPos, videoDuration) : rawPos
  );

  // Watch duration is monotonic: the client reports per-session watch
  // seconds starting from 0, so never overwrite a larger stored total
  // (merely opening a lesson must not wipe watch history).
  const { data: existingProgress } = await supabase
    .from('lesson_progress')
    .select('watch_duration_seconds')
    .eq('student_id', user.id)
    .eq('lesson_id', lesson.id)
    .maybeSingle();
  const watchDurationSeconds = Math.max(
    Math.round(rawDur),
    existingProgress?.watch_duration_seconds ?? 0
  );

  // Upsert playback position without touching `completed` or `completed_at`.
  // `course_id` is always derived server-side from `lessons.course_id`.
  const { error: upsertError } = await supabase.from('lesson_progress').upsert(
    {
      student_id: user.id,
      lesson_id: lesson.id,
      course_id: lesson.course_id,
      last_position_seconds: positionSeconds,
      watch_duration_seconds: watchDurationSeconds,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'student_id,lesson_id' }
  );

  if (upsertError) {
    console.error('video progress upsert failed', upsertError);
    return NextResponse.json(
      { error: 'Could not save lesson progress' },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true });
}
