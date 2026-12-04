import { createAdminClient } from '@/lib/supabase/server';

/**
 * In-app notification helper (Academy 2.0 Phase 3).
 *
 * ALL notification creation goes through the admin client. The only
 * notifications INSERT policy is `notifications_admin_insert`
 * (WITH CHECK is_admin()), so a user-scoped insert is rejected by RLS
 * and fails silently (plan B3.13). This helper is the single place
 * that writes notifications; callers never insert into the table
 * directly. No email is sent here — in-app only.
 */
export async function notifyUsers(
  userIds: string[],
  notification: { title: string; body: string; link?: string | null }
): Promise<{ notified: number }> {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) return { notified: 0 };

  const title = notification.title.trim();
  const body = notification.body.trim();
  if (!title || !body) return { notified: 0 };

  try {
    const adminSupabase = await createAdminClient();
    const rows = uniqueIds.map((userId) => ({
      user_id: userId,
      title: title.slice(0, 200),
      body: body.slice(0, 1000),
      link: notification.link ?? null,
      is_read: false,
    }));

    // Insert in chunks so a large broadcast (e.g. a global
    // announcement to every student) stays a single logical write.
    const CHUNK = 200;
    let notified = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const { data, error } = await adminSupabase
        .from('notifications')
        .insert(rows.slice(i, i + CHUNK))
        .select('id');
      if (error) {
        console.error('Failed to create notifications:', error);
        break;
      }
      notified += data?.length ?? 0;
    }
    return { notified };
  } catch (err) {
    // A failed notification must never break the action that triggered it.
    console.error('Failed to create notifications:', err);
    return { notified: 0 };
  }
}

/**
 * User ids of every admin / super_admin, plus the instructor of the
 * given course when there is one. Used for community moderation
 * notifications (new post, new report).
 */
export async function getCourseStaffUserIds(courseId: string): Promise<string[]> {
  try {
    const adminSupabase = await createAdminClient();
    const { data: staff } = await adminSupabase
      .from('profiles')
      .select('id')
      .in('role', ['admin', 'super_admin']);
    const { data: course } = await adminSupabase
      .from('courses')
      .select('instructor_id')
      .eq('id', courseId)
      .single();
    const ids = (staff || []).map((p: { id: string }) => p.id);
    if (course?.instructor_id) ids.push(course.instructor_id as string);
    return [...new Set(ids)];
  } catch (err) {
    console.error('Failed to resolve course staff:', err);
    return [];
  }
}

/** User ids of every student with an active enrolment in the course. */
export async function getEnrolledStudentIds(courseId: string): Promise<string[]> {
  try {
    const adminSupabase = await createAdminClient();
    const { data } = await adminSupabase
      .from('enrolments')
      .select('student_id')
      .eq('course_id', courseId)
      .eq('is_active', true);
    return [...new Set((data || []).map((r: { student_id: string }) => r.student_id))];
  } catch (err) {
    console.error('Failed to resolve enrolled students:', err);
    return [];
  }
}

/** User ids of every student profile (global announcement audience). */
export async function getAllStudentIds(): Promise<string[]> {
  try {
    const adminSupabase = await createAdminClient();
    const { data } = await adminSupabase
      .from('profiles')
      .select('id')
      .eq('role', 'student');
    return (data || []).map((p: { id: string }) => p.id);
  } catch (err) {
    console.error('Failed to resolve all students:', err);
    return [];
  }
}
