'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { notExpiredFilter } from '@/lib/enrolments';
import { issueCertificate } from '@/lib/certificates';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function markLessonComplete(lessonId: string, courseId: string) {
  if (!UUID_RE.test(lessonId) || !UUID_RE.test(courseId)) {
    return { error: 'Invalid lesson or course identifier' };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'Authentication required' };
  }

  // Enrolment gate (security fix, 11 Dec 2026): progress may only be
  // recorded for a current enrolment. The lesson page is gated, but this
  // action is callable directly — without this check an expired (or
  // never-enrolled) student could mark every lesson complete and satisfy
  // the certificate lessons check. Staff are exempt, as in the video
  // token route.
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();

  if (profile?.is_active === false) {
    return { error: 'Your account is currently disabled.' };
  }

  // Instructor scope: only the course's own instructor is staff here;
  // any other instructor must be enrolled like a student.
  let isStaff =
    profile?.role === 'admin' || profile?.role === 'super_admin';
  if (!isStaff && profile?.role === 'instructor') {
    const { data: course } = await supabase
      .from('courses')
      .select('instructor_id')
      .eq('id', courseId)
      .maybeSingle();
    isStaff = course?.instructor_id === user.id;
  }
  if (!isStaff) {
    const { data: enrolment } = await supabase
      .from('enrolments')
      .select('id')
      .eq('student_id', user.id)
      .eq('course_id', courseId)
      .eq('is_active', true)
      .or(notExpiredFilter())
      .maybeSingle();
    if (!enrolment) {
      return { error: 'An active enrolment is required to complete lessons in this course.' };
    }
  }

  const { data: lesson } = await supabase
    .from('lessons')
    .select('id, is_published')
    .eq('id', lessonId)
    .eq('course_id', courseId)
    .maybeSingle();

  if (!lesson || (!lesson.is_published && !isStaff)) {
    return { error: 'Lesson not found' };
  }

  // Video lessons complete only by watched coverage (90%) — never by click.
  const { data: rpcResult, error } = await supabase.rpc('complete_non_video_lesson', {
    p_lesson_id: lessonId,
  });
  if (error) {
    console.error('complete_non_video_lesson failed', error);
    return { error: 'Video lessons complete automatically once you have watched 90%.' };
  }

  // Staff preview (not enrolled) mints nothing in the RPC and must
  // never mint a completion record or certificate here either. Staff
  // who are also enrolled proceed as students.
  const rpcSkipped =
    rpcResult !== null &&
    typeof rpcResult === 'object' &&
    (rpcResult as Record<string, unknown>).skipped === true;
  if (isStaff && rpcSkipped) {
    revalidatePath(`/student/courses/${courseId}`);
    revalidatePath(`/student/courses/${courseId}/lessons/${lessonId}`);
    return { success: true, certificateIssued: false };
  }

  // Check if all published course lessons are now completed (intersecting
  // lesson_id against published lessons so unpublished progress never counts).
  const { data: allLessonsRaw, error: allLessonsError } = await supabase
    .from('lessons')
    .select('id, module_id')
    .eq('course_id', courseId)
    .eq('is_published', true);
  const { data: publishedModules, error: modulesError } = await supabase
    .from('modules')
    .select('id')
    .eq('course_id', courseId)
    .eq('is_published', true);
  const publishedModuleIds = new Set((publishedModules || []).map((m) => m.id));
  const allLessons = (allLessonsRaw || []).filter((l) =>
    publishedModuleIds.has(l.module_id)
  );

  const { data: completedProgress, error: completedError } = await supabase
    .from('lesson_progress')
    .select('lesson_id')
    .eq('student_id', user.id)
    .eq('course_id', courseId)
    .eq('completed', true);

  if (allLessonsError || modulesError || completedError) {
    // Surface the failure so the button stays retryable instead of
    // locking to "completed" with no completion record behind it.
    console.error('markLessonComplete completion check failed', allLessonsError || completedError);
    return { error: 'Lesson saved, but course completion could not be verified. Please try again.' };
  }

  let certificateIssued = false;
  if (allLessons && completedProgress && allLessons.length > 0) {
    const completedSet = new Set(completedProgress.map((p) => p.lesson_id));
    const allPublishedCompleted = allLessons.every((l) => completedSet.has(l.id));

    if (allPublishedCompleted) {
      // Server-side completion recording via SECURITY DEFINER RPC
      // (students have no direct INSERT policy on course_completions).
      const { error: completionError } = await supabase.rpc('record_course_completion', {
        p_course_id: courseId,
      });
      if (completionError) {
        console.error('record_course_completion failed', completionError);
        return { error: 'Could not record course completion. Please try again.' };
      }

      // Attempt certificate issuance if enabled & assessments are also passed.
      const certResult = await issueCertificate(user.id, courseId);
      if (certResult?.success && !certResult.alreadyIssued) {
        certificateIssued = true;
      }
    }
  }

  revalidatePath(`/student/courses/${courseId}`);
  revalidatePath(`/student/courses/${courseId}/lessons/${lessonId}`);
  revalidatePath('/student/dashboard');
  revalidatePath('/student/certificates');

  return { success: true, certificateIssued };
}

export async function updateProfile(prevState: any, formData?: FormData) {
  // The account page passes this action directly to <form action={...}>,
  // so React calls it with only the FormData as the first argument and
  // formData (2nd param) is undefined. Normalise so it also keeps working
  // via useActionState(prevState, formData).
  const fd = formData ?? (prevState as FormData);
  const fullName = fd.get('fullName') as string;
  const phone = fd.get('phone') as string;
  const bio = fd.get('bio') as string;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: 'Authentication required' };
  }

  const { error } = await supabase
    .from('profiles')
    .update({
      full_name: fullName,
      phone: phone,
      bio: bio,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id);

  if (error) {
    return { error: error.message };
  }

  revalidatePath('/student/account');
  return { success: 'Profile successfully updated!' };
}

export async function markNotificationRead(notificationId: string) {
  if (!UUID_RE.test(notificationId)) {
    return { error: 'Notification not found' };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  const { data: updated, error } = await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('id', notificationId)
    .eq('user_id', user.id)
    .select('id');

  if (error) {
    console.error('markNotificationRead failed', error);
    return { error: 'Could not mark notification as read' };
  }
  if (!updated || updated.length === 0) {
    return { error: 'Notification not found' };
  }

  revalidatePath('/student/notifications');
  return { success: true };
}

export async function deleteNotification(notificationId: string) {
  if (!UUID_RE.test(notificationId)) return { error: 'Notification not found' };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: 'Authentication required' };
  const { data: deleted, error } = await supabase.from('notifications').delete().eq('id', notificationId).eq('user_id', user.id).select('id');
  if (error) { console.error('deleteNotification failed', error); return { error: 'Could not delete notification' }; }
  if (!deleted || deleted.length === 0) return { error: 'Notification not found' };
  revalidatePath('/student/notifications');
  return { success: true };
}
