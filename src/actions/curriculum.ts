'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { generateSlug } from '@/lib/utils';
import { requireCourseAccess } from '@/lib/roles';
import type { FormActionState } from './admin';
import {
  extractYouTubeVideoId,
  verifyYouTubeVideoResolves,
  youtubeResolveErrorMessage,
} from '@/lib/youtube';

/**
 * Curriculum actions (Academy 2.0 Phase 1).
 *
 * Admin course/module/lesson CRUD + ordering + duplicate-as-template,
 * all database-backed. Every action checks the caller's role server-side
 * first (audit H6): admins/super_admins may manage any course, an
 * instructor only courses where courses.instructor_id is their own id.
 * RLS policies (modules_admin_write, lessons_admin_write) are the backstop.
 *
 * Duplicate-as-template copies the course structure only — modules,
 * lessons and lesson resources. It never copies students, enrolments,
 * payments or progress, and copied lessons start with no video attached
 * (video_youtube_id null, video_status 'none') so one YouTube video is
 * never silently shared across lessons.
 */

const LESSON_TYPES = ['video', 'text', 'pdf', 'resource', 'live_class', 'quiz'] as const;
type LessonType = (typeof LESSON_TYPES)[number];

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

async function nextModuleSortOrder(supabase: SupabaseClient, courseId: string): Promise<number> {
  const { data } = await supabase
    .from('modules')
    .select('sort_order')
    .eq('course_id', courseId)
    .order('sort_order', { ascending: false })
    .limit(1);
  return (data?.[0]?.sort_order ?? -1) + 1;
}

async function nextLessonSortOrder(supabase: SupabaseClient, moduleId: string): Promise<number> {
  const { data } = await supabase
    .from('lessons')
    .select('sort_order')
    .eq('module_id', moduleId)
    .order('sort_order', { ascending: false })
    .limit(1);
  return (data?.[0]?.sort_order ?? -1) + 1;
}

function revalidateCurriculum(courseId: string) {
  revalidatePath(`/admin/courses/${courseId}/curriculum`);
  revalidatePath(`/admin/courses/${courseId}`);
  revalidatePath('/admin/courses');
  revalidatePath('/courses');
}

/**
 * Validate the YouTube video ID field from a lesson form.
 *
 * Returns the ID to store (or null when the field is empty), or an error
 * string. The resolve check runs here, server-side, so an admin cannot
 * attach a mistyped, deleted or non-embeddable video ID. When the ID is
 * unchanged from the stored one the network check is skipped — the video
 * was already verified when it was attached.
 */
async function resolveYouTubeVideoId(
  rawInput: string | null | undefined,
  currentVideoId: string | null
): Promise<{ videoId: string | null } | { error: string }> {
  const input = (rawInput ?? '').trim();
  if (!input) return { videoId: null };
  const videoId = extractYouTubeVideoId(input);
  if (!videoId) {
    return {
      error:
        'Enter a valid YouTube video ID or a full YouTube link (for example, dQw4w9WgXcQ).',
    };
  }
  if (videoId === currentVideoId) return { videoId };
  const check = await verifyYouTubeVideoResolves(videoId);
  if (!check.ok) return { error: youtubeResolveErrorMessage(check.reason) };
  return { videoId };
}

// ---------------------------------------------------------------- modules

export async function createModule(courseId: string, formData: FormData) {
  await requireCourseAccess(courseId);
  const title = (formData.get('title') as string)?.trim();
  const description = (formData.get('description') as string)?.trim() || null;
  if (!title) return { error: 'Module title is required' };

  const supabase = await createClient();
  const { error } = await supabase.from('modules').insert({
    course_id: courseId,
    title,
    description,
    sort_order: await nextModuleSortOrder(supabase, courseId),
    is_published: false,
  });
  if (error) return { error: error.message || 'Could not create the module' };
  revalidateCurriculum(courseId);
}

export async function updateModule(moduleId: string, formData: FormData) {
  const supabase = await createClient();
  const { data: module } = await supabase
    .from('modules')
    .select('course_id')
    .eq('id', moduleId)
    .single();
  if (!module?.course_id) return { error: 'Module not found' };
  await requireCourseAccess(module.course_id);

  const title = (formData.get('title') as string)?.trim();
  const description = (formData.get('description') as string)?.trim() || null;
  const isPublished = formData.get('isPublished') === 'on';
  if (!title) return { error: 'Module title is required' };

  const { error } = await supabase
    .from('modules')
    .update({ title, description, is_published: isPublished, updated_at: new Date().toISOString() })
    .eq('id', moduleId);
  if (error) return { error: error.message || 'Could not update the module' };
  revalidateCurriculum(module.course_id);
}

export async function deleteModule(moduleId: string) {
  const supabase = await createClient();
  const { data: module } = await supabase
    .from('modules')
    .select('course_id')
    .eq('id', moduleId)
    .single();
  if (!module?.course_id) return { error: 'Module not found' };
  await requireCourseAccess(module.course_id);

  // Lessons in the module are removed by the FK ON DELETE CASCADE.
  const { error } = await supabase.from('modules').delete().eq('id', moduleId);
  if (error) return { error: error.message || 'Could not delete the module' };
  revalidateCurriculum(module.course_id);
}

export async function moveModule(moduleId: string, direction: 'up' | 'down') {
  const supabase = await createClient();
  const { data: module } = await supabase
    .from('modules')
    .select('id, course_id, sort_order')
    .eq('id', moduleId)
    .single();
  if (!module?.course_id) return { error: 'Module not found' };
  await requireCourseAccess(module.course_id);

  const neighbourQuery = supabase
    .from('modules')
    .select('id, sort_order')
    .eq('course_id', module.course_id);
  const { data: neighbour } =
    direction === 'up'
      ? await neighbourQuery.lt('sort_order', module.sort_order).order('sort_order', { ascending: false }).limit(1).single()
      : await neighbourQuery.gt('sort_order', module.sort_order).order('sort_order', { ascending: true }).limit(1).single();
  if (!neighbour) return;

  await supabase.from('modules').update({ sort_order: neighbour.sort_order }).eq('id', module.id);
  await supabase.from('modules').update({ sort_order: module.sort_order }).eq('id', neighbour.id);
  revalidateCurriculum(module.course_id);
}

// ---------------------------------------------------------------- lessons

export async function createLesson(
  moduleId: string,
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const supabase = await createClient();
  const { data: module } = await supabase
    .from('modules')
    .select('id, course_id')
    .eq('id', moduleId)
    .single();
  if (!module?.course_id) return { error: 'Module not found' };
  await requireCourseAccess(module.course_id);

  const title = (formData.get('title') as string)?.trim();
  const type = (formData.get('type') as string) as LessonType;
  const description = (formData.get('description') as string)?.trim() || null;
  const durationMinutes = parseInt(formData.get('durationMinutes') as string) || null;
  const isPreview = formData.get('isPreview') === 'on';
  if (!title) return { error: 'Lesson title is required' };
  if (!LESSON_TYPES.includes(type)) return { error: 'Choose a valid lesson type' };

  // Video lessons: attach a YouTube video (Unlisted, uploaded by the owner
  // in YouTube Studio). Non-video lessons never carry a video ID.
  let videoYoutubeId: string | null = null;
  let videoStatus = 'none';
  if (type === 'video') {
    const resolved = await resolveYouTubeVideoId(
      formData.get('youtubeVideoId') as string,
      null
    );
    if ('error' in resolved) return { error: resolved.error };
    videoYoutubeId = resolved.videoId;
    videoStatus = videoYoutubeId ? 'ready' : 'none';
  }

  const { error } = await supabase.from('lessons').insert({
    module_id: module.id,
    course_id: module.course_id,
    title,
    slug: generateSlug(title) + '-' + Math.random().toString(36).substring(2, 6),
    description,
    type,
    duration_minutes: durationMinutes,
    is_preview: isPreview,
    is_published: false,
    video_provider: 'youtube',
    video_status: videoStatus,
    video_youtube_id: videoYoutubeId,
    sort_order: await nextLessonSortOrder(supabase, module.id),
  });
  if (error) return { error: error.message || 'Could not create the lesson' };
  revalidateCurriculum(module.course_id);
  return { success: 'Lesson added' };
}

export async function updateLesson(
  lessonId: string,
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const supabase = await createClient();
  const { data: lesson } = await supabase
    .from('lessons')
    .select('course_id, video_youtube_id')
    .eq('id', lessonId)
    .single();
  if (!lesson?.course_id) return { error: 'Lesson not found' };
  await requireCourseAccess(lesson.course_id);

  const title = (formData.get('title') as string)?.trim();
  const type = (formData.get('type') as string) as LessonType;
  const description = (formData.get('description') as string)?.trim() || null;
  const durationMinutes = parseInt(formData.get('durationMinutes') as string) || null;
  const isPreview = formData.get('isPreview') === 'on';
  const isPublished = formData.get('isPublished') === 'on';
  if (!title) return { error: 'Lesson title is required' };
  if (!LESSON_TYPES.includes(type)) return { error: 'Choose a valid lesson type' };

  // Video fields are only touched for video lessons. Changing a lesson to a
  // non-video type leaves any stored video ID in place (it is not shown or
  // played for non-video lessons), so switching the type back restores it.
  const videoUpdate: {
    video_provider?: string;
    video_status?: string;
    video_youtube_id?: string | null;
  } = {};
  if (type === 'video') {
    const resolved = await resolveYouTubeVideoId(
      formData.get('youtubeVideoId') as string,
      lesson.video_youtube_id
    );
    if ('error' in resolved) return { error: resolved.error };
    videoUpdate.video_provider = 'youtube';
    videoUpdate.video_youtube_id = resolved.videoId;
    videoUpdate.video_status = resolved.videoId ? 'ready' : 'none';
  }

  const { error } = await supabase
    .from('lessons')
    .update({
      title,
      type,
      description,
      duration_minutes: durationMinutes,
      is_preview: isPreview,
      is_published: isPublished,
      ...videoUpdate,
      updated_at: new Date().toISOString(),
    })
    .eq('id', lessonId);
  if (error) return { error: error.message || 'Could not update the lesson' };
  revalidateCurriculum(lesson.course_id);
  return { success: 'Lesson saved' };
}

export async function deleteLesson(lessonId: string) {
  const supabase = await createClient();
  const { data: lesson } = await supabase
    .from('lessons')
    .select('course_id')
    .eq('id', lessonId)
    .single();
  if (!lesson?.course_id) return { error: 'Lesson not found' };
  await requireCourseAccess(lesson.course_id);

  const { error } = await supabase.from('lessons').delete().eq('id', lessonId);
  if (error) return { error: error.message || 'Could not delete the lesson' };
  revalidateCurriculum(lesson.course_id);
}

export async function moveLesson(lessonId: string, direction: 'up' | 'down') {
  const supabase = await createClient();
  const { data: lesson } = await supabase
    .from('lessons')
    .select('id, course_id, module_id, sort_order')
    .eq('id', lessonId)
    .single();
  if (!lesson?.course_id) return { error: 'Lesson not found' };
  await requireCourseAccess(lesson.course_id);

  const neighbourQuery = supabase
    .from('lessons')
    .select('id, sort_order')
    .eq('module_id', lesson.module_id);
  const { data: neighbour } =
    direction === 'up'
      ? await neighbourQuery.lt('sort_order', lesson.sort_order).order('sort_order', { ascending: false }).limit(1).single()
      : await neighbourQuery.gt('sort_order', lesson.sort_order).order('sort_order', { ascending: true }).limit(1).single();
  if (!neighbour) return;

  await supabase.from('lessons').update({ sort_order: neighbour.sort_order }).eq('id', lesson.id);
  await supabase.from('lessons').update({ sort_order: lesson.sort_order }).eq('id', neighbour.id);
  revalidateCurriculum(lesson.course_id);
}

// ------------------------------------------------------- duplicate (template)

export async function duplicateCourse(courseId: string) {
  await requireCourseAccess(courseId);

  const supabase = await createClient();
  const { data: course, error: courseError } = await supabase
    .from('courses')
    .select('*')
    .eq('id', courseId)
    .single();
  if (courseError || !course) {
    return { error: courseError?.message || 'Course not found' };
  }

  const copyTitle = `${course.title} (Copy)`;
  const { data: newCourse, error: insertError } = await supabase
    .from('courses')
    .insert({
      title: copyTitle,
      slug: generateSlug(course.title) + '-copy-' + Math.random().toString(36).substring(2, 6),
      short_description: course.short_description,
      description: course.description,
      category_id: course.category_id,
      instructor_id: course.instructor_id,
      instructor_name: course.instructor_name,
      price: course.price,
      currency: course.currency,
      access_type: course.access_type,
      duration_text: course.duration_text,
      difficulty_level: course.difficulty_level,
      mode: course.mode,
      learning_objectives: course.learning_objectives,
      requirements: course.requirements,
      target_audience: course.target_audience,
      status: 'draft',
    })
    .select('id')
    .single();
  if (insertError || !newCourse) {
    return { error: insertError?.message || 'Could not duplicate the course' };
  }

  // Copy the structure: modules, then their lessons, then lesson resources.
  // Students, enrolments, payments and progress are never copied.
  const { data: modules } = await supabase
    .from('modules')
    .select('*')
    .eq('course_id', courseId)
    .order('sort_order', { ascending: true });

  for (const module of modules ?? []) {
    const { data: newModule } = await supabase
      .from('modules')
      .insert({
        course_id: newCourse.id,
        title: module.title,
        description: module.description,
        sort_order: module.sort_order,
        is_published: false,
      })
      .select('id')
      .single();
    if (!newModule) continue;

    const { data: lessons } = await supabase
      .from('lessons')
      .select('*')
      .eq('module_id', module.id)
      .order('sort_order', { ascending: true });

    for (const lesson of lessons ?? []) {
      const { data: newLesson } = await supabase
        .from('lessons')
        .insert({
          module_id: newModule.id,
          course_id: newCourse.id,
          title: lesson.title,
          slug: generateSlug(lesson.title) + '-' + Math.random().toString(36).substring(2, 6),
          description: lesson.description,
          type: lesson.type,
          content: lesson.content,
          duration_minutes: lesson.duration_minutes,
          sort_order: lesson.sort_order,
          is_preview: lesson.is_preview,
          is_published: false,
          published: false,
          video_provider: 'youtube',
          video_status: 'none',
          video_cf_uid: null,
          video_youtube_id: null,
        })
        .select('id')
        .single();
      if (!newLesson) continue;

      const { data: resources } = await supabase
        .from('lesson_resources')
        .select('*')
        .eq('lesson_id', lesson.id)
        .order('sort_order', { ascending: true });
      for (const resource of resources ?? []) {
        await supabase.from('lesson_resources').insert({
          lesson_id: newLesson.id,
          title: resource.title,
          file_url: resource.file_url,
          file_type: resource.file_type,
          file_size_bytes: resource.file_size_bytes,
          is_downloadable: resource.is_downloadable,
          sort_order: resource.sort_order,
        });
      }
    }
  }

  revalidatePath('/admin/courses');
  revalidatePath('/courses');
  redirect(`/admin/courses/${newCourse.id}`);
}
