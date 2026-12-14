import { type NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { buildYouTubeEmbedUrl, isValidYouTubeVideoId } from '@/lib/youtube';
import { notExpiredFilter } from '@/lib/enrolments';

/**
 * Returns the YouTube video ID and privacy-enhanced embed URL for a lesson,
 * to authorised users only.
 *
 * What this endpoint does and does NOT do (decision 9 Dec 2026: lesson
 * videos are hosted on YouTube as Unlisted, replacing Cloudflare Stream):
 *
 * - It gates DELIVERY of the video ID: only a signed-in user with an active
 *   enrolment (or an admin / super_admin / instructor, or a free-preview
 *   lesson) ever receives it.
 * - It does NOT control USE of the ID. Once the browser has the video ID, a
 *   student can share the link, embed it on another site, or download the
 *   video. Unlisted links never expire, and a standard YouTube account
 *   cannot restrict embedding to one domain. Do not present this as access
 *   control.
 *
 * There is no signed token to issue or expire: YouTube has no equivalent of
 * the old Stream signed playback token, so there is no token expiry to
 * record. The rate limit and the access log below are the remaining
 * controls.
 *
 * Fail-closed: a lesson with no YouTube video attached returns 404, never a
 * placeholder, mock or empty embed.
 */
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const lessonId = searchParams.get('lessonId');

  if (!lessonId) {
    return NextResponse.json({ error: 'lessonId is required' }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // 1. Fetch lesson details
  const { data: lesson, error: lessonError } = await supabase
    .from('lessons')
    .select('id, course_id, video_youtube_id, is_published, is_preview')
    .eq('id', lessonId)
    .single();

  if (lessonError || !lesson) {
    return NextResponse.json({ error: 'Lesson not found' }, { status: 404 });
  }

  // 1b. Unpublished lessons must not issue video access to students
  // (audit fix, 7 Dec 2026): a 404 hides unpublished content instead of
  // leaking that it exists. Only admins, super admins, and instructors
  // can preview unpublished lessons.
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();

  // Disabled accounts (security fix, 11 Dec 2026): no video access.
  if (profile?.is_active === false) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const isPrivileged =
    profile?.role === 'admin' ||
    profile?.role === 'super_admin' ||
    profile?.role === 'instructor';

  if (!lesson.is_published && !isPrivileged) {
    return NextResponse.json({ error: 'Lesson not found' }, { status: 404 });
  }

  // 2. If not a free-preview lesson, verify enrolment
  if (!lesson.is_preview) {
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
        return NextResponse.json(
          { error: 'Active enrolment required to access this lesson' },
          { status: 403 }
        );
      }
    }
  }

  // 3. Rate limit: max 20 video requests per student per hour per lesson
  const oneHourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
  const { count: accessCount } = await supabase
    .from('video_access_logs')
    .select('id', { count: 'exact', head: true })
    .eq('student_id', user.id)
    .eq('lesson_id', lesson.id)
    .gte('token_issued_at', oneHourAgo);

  if (accessCount && accessCount >= 20) {
    return NextResponse.json(
      { error: 'Too many video requests. Please wait before retrying.' },
      { status: 429 }
    );
  }

  // 4. Fail closed: no YouTube video attached, no video access.
  const videoId = lesson.video_youtube_id;
  // Server-side ID validation: a malformed stored value (bad paste, legacy
  // row, tampered data) must fail closed exactly like a missing video,
  // never be interpolated into an embed URL.
  if (!videoId || !isValidYouTubeVideoId(videoId)) {
    return NextResponse.json(
      { error: 'No video has been attached to this lesson yet' },
      { status: 404 }
    );
  }

  // 5. Log access for audit trail and rate limiting.
  // token_expires_at stays NULL: a YouTube Unlisted link has no expiry
  // to record (the column is nullable).
  await supabase.from('video_access_logs').insert({
    student_id: user.id,
    lesson_id: lesson.id,
    token_issued_at: new Date().toISOString(),
    token_expires_at: null,
  });

  return NextResponse.json({
    videoId,
    embedUrl: buildYouTubeEmbedUrl(videoId),
  });
}
