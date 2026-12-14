import { type NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { notExpiredFilter } from '@/lib/enrolments';
import { issueCertificate } from '@/lib/certificates';
import { checkRateLimit } from '@/lib/rate-limit';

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

  const segStart = body.segmentStart ?? null;
  const segEnd = body.segmentEnd ?? null;
  const rate = body.rate ?? 1;
  const videoDurationReported = body.videoDurationSeconds ?? 0;
  for (const v of [segStart, segEnd]) {
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_VIDEO_SECONDS)) {
      return NextResponse.json({ error: 'Invalid segment' }, { status: 400 });
    }
  }
  if (typeof rate !== 'number' || ![0.5,0.75,1,1.25,1.5,1.75,2].includes(rate) ||
      typeof videoDurationReported !== 'number' || !Number.isFinite(videoDurationReported) ||
      videoDurationReported < 0 || videoDurationReported > MAX_VIDEO_SECONDS) {
    return NextResponse.json({ error: 'Invalid rate or duration' }, { status: 400 });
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

  const rl = await checkRateLimit(`video_progress:${user.id}:${lesson.id}`, 30, 60);
  if (!rl.allowed) return NextResponse.json({ error: 'Too many progress updates' }, { status: 429 });

  // Coverage/completion decided server-side in the RPC: segment validation,
  // range merging, 90% auto-complete. Direct student writes are revoked.
  const { data: result, error: rpcError } = await supabase.rpc('record_lesson_progress', {
    p_lesson_id: lesson.id,
    p_segment_start: segStart,
    p_segment_end: segEnd,
    p_rate: rate,
    p_position: rawPos,
    p_duration: videoDurationReported,
  });
  if (rpcError) {
    console.error('record_lesson_progress failed', rpcError);
    return NextResponse.json({ error: 'Could not save lesson progress' }, { status: 500 });
  }
  const r = (result ?? {}) as Record<string, unknown>;

  // On completion, record course completion + certificate (students only).
  if (r.completed === true && r.privileged !== true) {
    const { data: allLessonsRaw } = await supabase.from('lessons').select('id, module_id')
      .eq('course_id', lesson.course_id).eq('is_published', true);
    const { data: publishedModules } = await supabase.from('modules').select('id')
      .eq('course_id', lesson.course_id).eq('is_published', true);
    const publishedModuleIds = new Set((publishedModules || []).map((m) => m.id));
    const allLessons = (allLessonsRaw || []).filter((l) => publishedModuleIds.has(l.module_id));
    const { data: done } = await supabase.from('lesson_progress').select('lesson_id')
      .eq('student_id', user.id).eq('course_id', lesson.course_id).eq('completed', true);
    if (allLessons?.length && done) {
      const doneSet = new Set(done.map((d) => d.lesson_id));
      if (allLessons.every((l) => doneSet.has(l.id))) {
        await supabase.rpc('record_course_completion', { p_course_id: lesson.course_id });
        await issueCertificate(user.id, lesson.course_id);
      }
    }
  }

  return NextResponse.json({
    success: true,
    coveragePercent: typeof r.coveragePercent === 'number' ? r.coveragePercent : 0,
    completed: r.completed === true,
  });
}
