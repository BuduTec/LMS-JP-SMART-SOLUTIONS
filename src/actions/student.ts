'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { notExpiredFilter } from '@/lib/enrolments';

export async function markLessonComplete(lessonId: string, courseId: string) {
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
    .select('role')
    .eq('id', user.id)
    .single();
  const isStaff =
    profile?.role === 'admin' ||
    profile?.role === 'super_admin' ||
    profile?.role === 'instructor';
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

  // Upsert progress
  const { error } = await supabase.from('lesson_progress').upsert(
    {
      student_id: user.id,
      lesson_id: lessonId,
      course_id: courseId,
      completed: true,
      completed_at: new Date().toISOString(),
    },
    { onConflict: 'student_id,lesson_id' }
  );

  if (error) {
    return { error: error.message };
  }

  // Check if all course lessons are now completed.
  // lesson_progress has NO id column (PK is (student_id, lesson_id)), so
  // select lesson_id — selecting id errored and this check never fired
  // (same bug class as plan B3.12).
  const { data: allLessons } = await supabase
    .from('lessons')
    .select('id')
    .eq('course_id', courseId)
    .eq('is_published', true);

  const { data: completedProgress } = await supabase
    .from('lesson_progress')
    .select('lesson_id')
    .eq('student_id', user.id)
    .eq('course_id', courseId)
    .eq('completed', true);

  if (
    allLessons &&
    completedProgress &&
    allLessons.length > 0 &&
    completedProgress.length >= allLessons.length
  ) {
    // Record course completion (best-effort: no student INSERT policy on
    // course_completions — Phase 2 rewires this to record_course_completion()).
    await supabase.from('course_completions').upsert(
      {
        student_id: user.id,
        course_id: courseId,
        completed_at: new Date().toISOString(),
      },
      { onConflict: 'student_id,course_id' }
    );
  }

  revalidatePath(`/student/courses/${courseId}`);
  revalidatePath(`/student/courses/${courseId}/lessons/${lessonId}`);
  revalidatePath('/student/dashboard');

  return { success: true };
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
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return;

  await supabase
    .from('notifications')
    .update({ is_read: true })
    .eq('id', notificationId)
    .eq('user_id', user.id);

  revalidatePath('/student/notifications');
}
