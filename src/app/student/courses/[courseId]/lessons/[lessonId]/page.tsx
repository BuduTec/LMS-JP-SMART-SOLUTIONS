import React from 'react';
import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Lesson, LessonResource } from '@/types';
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Download,
} from 'lucide-react';
import { maskEmail } from '@/lib/utils';
import { LessonCompleteButton } from '@/components/student/LessonCompleteButton';
import { VideoPlayer } from '@/components/VideoPlayer';
import { notExpiredFilter } from '@/lib/enrolments';
import { sanitizeHref } from '@/lib/format';

interface LessonViewerPageProps {
  params: Promise<{
    courseId: string;
    lessonId: string;
  }>;
}

export default async function LessonViewerPage({ params }: LessonViewerPageProps) {
  const { courseId, lessonId } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      courseId
    );

  // The URL id may be a UUID or a slug; resolve the real course id first.
  const courseQuery = supabase.from('courses').select('id');
  const { data: courseRow } = await (
    isUuid ? courseQuery.eq('id', courseId) : courseQuery.eq('slug', courseId)
  ).maybeSingle();
  if (!courseRow) notFound();
  const resolvedCourseId = courseRow.id as string;

  // Enrolment is verified for EVERY course (audit H2): no seeded-course
  // exemption. A student without an active, unexpired enrolment goes back
  // to the catalogue (security fix, 11 Dec 2026: expiry is enforced).
  const { data: enrolment } = await supabase
    .from('enrolments')
    .select('id')
    .eq('student_id', user.id)
    .eq('course_id', resolvedCourseId)
    .eq('is_active', true)
    .or(notExpiredFilter())
    .single();

  if (!enrolment) redirect('/courses');

  // Fetch current lesson. Explicit columns only: video_youtube_id (and
  // the legacy video_cf_uid) must never be selected here — the video ID
  // is delivered only through /api/video/token, and selecting '*' would
  // load it into this page's data (security fix, 11 Dec 2026).
  const { data: lessonData } = await supabase
    .from('lessons')
    .select(`
      id,
      module_id,
      course_id,
      title,
      description,
      type,
      content,
      duration_minutes,
      video_provider,
      video_status,
      video_duration_seconds,
      is_preview,
      is_published,
      sort_order,
      created_at,
      updated_at,
      resources:lesson_resources(*)
    `)
    .eq('id', lessonId)
    .eq('course_id', resolvedCourseId)
    .maybeSingle();

  if (!lessonData) notFound();

  const lesson = lessonData as unknown as Lesson;

  // Unpublished lesson or unpublished module: not visible to students
  // (enrolled RLS alone would still return the row).
  const { data: lessonModule } = await supabase
    .from('modules')
    .select('is_published')
    .eq('id', lesson.module_id)
    .maybeSingle();
  if (!lesson.is_published || !lessonModule?.is_published) notFound();

  // Fetch all lessons in course to find prev and next
  const { data: allLessonsData } = await supabase
    .from('lessons')
    .select('id, title, module_id, sort_order')
    .eq('course_id', resolvedCourseId)
    .eq('is_published', true)
    .order('sort_order', { ascending: true });

  // Prev/next only through published modules.
  const { data: publishedModules } = await supabase
    .from('modules')
    .select('id')
    .eq('course_id', resolvedCourseId)
    .eq('is_published', true);
  const publishedModuleIds = new Set((publishedModules || []).map((m) => m.id));
  const allLessons = (allLessonsData || []).filter((l) =>
    publishedModuleIds.has(l.module_id)
  );
  const currentIndex = allLessons.findIndex((l) => l.id === lessonId);
  const prevLesson = currentIndex > 0 ? allLessons[currentIndex - 1] : null;
  const nextLesson =
    currentIndex < allLessons.length - 1 ? allLessons[currentIndex + 1] : null;

  // Check if current lesson is completed
  const { data: progress } = await supabase
    .from('lesson_progress')
    .select('completed, last_position_seconds, coverage_percent')
    .eq('student_id', user.id)
    .eq('lesson_id', lessonId)
    .maybeSingle();

  const isCompleted = progress?.completed ?? false;
  const initialPosition = progress?.last_position_seconds ?? 0;
  const maskedEmail = maskEmail(user.email || '');

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Top Navigation Bar */}
      <div className="flex items-center justify-between text-xs pb-2 border-b border-[#E1EBF5]">
        <Link
          href={`/student/courses/${courseId}`}
          className="text-jpblue font-bold flex items-center gap-1.5 hover:underline"
        >
          <ChevronLeft className="h-4 w-4" />
          <span>Back to Course Syllabus</span>
        </Link>

        <div className="flex items-center gap-3">
          {prevLesson && (
            <Link
              href={`/student/courses/${courseId}/lessons/${prevLesson.id}`}
              className="btn-outline text-xs py-1.5 px-3 flex items-center gap-1"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Previous</span>
            </Link>
          )}
          {nextLesson && (
            <Link
              href={`/student/courses/${courseId}/lessons/${nextLesson.id}`}
              className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      </div>

      {/* Lesson Media Viewer */}
      <div className="card-jp overflow-hidden border border-[#D5E1ED] bg-white">
        {lesson.type === 'video' && (
          <div className="relative w-full bg-slate-950">
            {/* YouTube lesson video (Unlisted) with watermark + custom controls. VideoPlayer manages its own aspect ratio and control bar; do not wrap it in aspect-video/overflow-hidden or the controls get clipped. */}
            <VideoPlayer
              key={lesson.id}
              lessonId={lesson.id}
              initialPosition={initialPosition}
              initialCoveragePercent={Number(progress?.coverage_percent ?? 0)}
              initialCompleted={isCompleted}
              watermarkText={maskedEmail}
            />
          </div>
        )}

        {lesson.type === 'text' && (
          <div className="p-8 sm:p-10 prose max-w-none text-sm text-jpdark leading-relaxed">
            <h1 className="text-2xl font-extrabold text-jpdark">{lesson.title}</h1>
            <div className="mt-4 whitespace-pre-wrap">{lesson.content}</div>
          </div>
        )}

        {lesson.type === 'resource' && (() => {
          const trimmed = lesson.content?.trim() || '';
          const safeResourceUrl = sanitizeHref(trimmed);
          const isUrl =
            !!safeResourceUrl && /^(https?:\/\/|\/)/.test(trimmed) && !trimmed.includes(' ');
          return (
            <div className="p-8 sm:p-10 space-y-4">
              <h1 className="text-2xl font-extrabold text-jpdark">{lesson.title}</h1>
              {isUrl ? (
                <a
                  href={safeResourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex items-center gap-2"
                >
                  <Download className="h-4 w-4" />
                  <span>Open Resource</span>
                </a>
              ) : trimmed ? (
                <div className="mt-4 whitespace-pre-wrap text-sm text-jpdark leading-relaxed">
                  {lesson.content}
                </div>
              ) : (
                <p className="text-xs text-amber-700 font-semibold">
                  No resource content is attached to this lesson yet.
                </p>
              )}
            </div>
          );
        })()}

        {lesson.type === 'pdf' && (() => {
          const safePdfUrl = sanitizeHref(lesson.content);
          return (
            <div className="p-8 text-center space-y-4">
              <FileText className="h-12 w-12 text-jpblue mx-auto" />
              <h2 className="text-lg font-bold text-jpdark">{lesson.title}</h2>
              <p className="text-xs text-jpmuted max-w-md mx-auto">
                This module includes a PDF reading and technical guide.
              </p>
              {safePdfUrl ? (
                <a
                  href={safePdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex items-center gap-2"
                >
                  <Download className="h-4 w-4" />
                  <span>Open PDF Document</span>
                </a>
              ) : (
                <p className="text-xs text-amber-700 font-semibold">
                  No valid PDF document URL is attached to this lesson yet.
                </p>
              )}
            </div>
          );
        })()}

        {/* Lesson Controls & Completion */}
        <div className="p-6 bg-[#F8FAFD] border-t border-[#E1EBF5] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-jpdark">{lesson.title}</h2>
            <p className="text-xs text-jpmuted mt-0.5">
              {lesson.description || 'Watch the video lesson completely to master this technical topic.'}
            </p>
          </div>

          {lesson.type === 'video' ? (
            <span className="text-xs font-bold text-jpmuted">
              {isCompleted
                ? 'Lesson completed'
                : 'Completes automatically at 90% watched'}
            </span>
          ) : (
            <LessonCompleteButton
              key={lesson.id}
              lessonId={lesson.id}
              courseId={resolvedCourseId}
              initialCompleted={isCompleted}
            />
          )}
        </div>
      </div>

      {/* Resources Section if any */}
      {lesson.resources && lesson.resources.length > 0 && (
        <div className="card-jp p-6 border border-[#D5E1ED] bg-white space-y-3">
          <h3 className="font-bold text-sm text-jpdark">Lesson Downloads & Project Files</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {lesson.resources.map((res: LessonResource) => {
              const safeUrl = sanitizeHref(res.file_url);
              if (!safeUrl) {
                return (
                  <div
                    key={res.id}
                    className="p-3 rounded-xl border border-[#D5E1ED] flex items-center justify-between text-xs text-jpmuted bg-slate-50"
                  >
                    <div className="flex items-center gap-2.5 truncate">
                      <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                      <span className="font-semibold truncate">{res.title}</span>
                    </div>
                    <span className="text-[10px] uppercase font-bold ml-2 shrink-0">Unavailable</span>
                  </div>
                );
              }
              return (
                <a
                  key={res.id}
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-3 rounded-xl border border-[#D5E1ED] hover:border-jpblue flex items-center justify-between text-xs text-jpdark hover:bg-jplight transition-colors"
                >
                  <div className="flex items-center gap-2.5 truncate">
                    <FileText className="h-4 w-4 text-jpblue shrink-0" />
                    <span className="font-semibold truncate">{res.title}</span>
                  </div>
                  <Download className="h-3.5 w-3.5 text-jpmuted shrink-0 ml-2" />
                </a>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
