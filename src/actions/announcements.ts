'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { requireRole, requireCourseAccess, getCaller } from '@/lib/roles';
import { notifyUsers, getAllStudentIds, getEnrolledStudentIds } from '@/lib/notifications';
import { createAuditLog } from '@/actions/admin';

/**
 * Announcement server actions (Academy 2.0 Phase 3).
 *
 * - Global announcements are admin-only (admin / super_admin).
 * - Course announcements: admins, or the instructor of that course
 *   (requireCourseAccess scopes instructors to their own courses).
 * - Publishing sets published_at = now() and notifies in-app:
 *   global → every student; course → enrolled students only.
 * - NO email is sent here (no Resend wiring in this slice; do not
 *   touch src/lib/email.ts).
 */

type ActionState = { error?: string; success?: string } | null;

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

async function notifyForAnnouncement(
  isGlobal: boolean,
  courseId: string | null,
  title: string,
  body: string
) {
  const userIds = isGlobal
    ? await getAllStudentIds()
    : courseId
      ? await getEnrolledStudentIds(courseId)
      : [];
  await notifyUsers(userIds, {
    title: isGlobal ? `Announcement: ${title}` : title,
    body: body.slice(0, 500),
    link: '/student/announcements',
  });
}

export async function publishAnnouncement(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const title = cleanText(formData.get('title'), 200);
  const body = cleanText(formData.get('body'), 5000);
  const isGlobal = formData.get('isGlobal') === 'on';
  const courseId = String(formData.get('courseId') ?? '') || null;

  if (!title) return { error: 'A title is required.' };
  if (!body) return { error: 'Write the announcement first.' };
  if (isGlobal && courseId) {
    return { error: 'An announcement is either global or for one course, not both.' };
  }
  if (!isGlobal && !courseId) {
    return { error: 'Choose a course for a course announcement, or tick “Global”.' };
  }

  const caller = await getCaller();
  if (!caller) return { error: 'Authentication required.' };
  try {
    if (isGlobal) {
      // Global announcements are admin-publish only.
      await requireRole(['admin', 'super_admin']);
    } else if (courseId) {
      await requireCourseAccess(courseId);
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to publish announcements.' };
  }

  const supabase = await createClient();
  const { data: announcement, error } = await supabase
    .from('announcements')
    .insert({
      author_id: caller.userId,
      title,
      body,
      course_id: isGlobal ? null : courseId,
      is_global: isGlobal,
      published_at: new Date().toISOString(),
    })
    .select('id')
    .single();

  if (error || !announcement) {
    return { error: error?.message || 'Could not publish the announcement.' };
  }

  await createAuditLog('publish_announcement', 'announcement', announcement.id, {
    title,
    is_global: isGlobal,
    course_id: courseId,
  });
  await notifyForAnnouncement(isGlobal, courseId, title, body);

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: 'Announcement published.' };
}

export async function editAnnouncement(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const title = cleanText(formData.get('title'), 200);
  const body = cleanText(formData.get('body'), 5000);

  if (!id) return { error: 'Announcement is required.' };
  if (!title) return { error: 'A title is required.' };
  if (!body) return { error: 'Write the announcement first.' };

  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id')
    .eq('id', id)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  try {
    if (existing.is_global) {
      await requireRole(['admin', 'super_admin']);
    } else if (existing.course_id) {
      await requireCourseAccess(existing.course_id);
    } else {
      await requireRole(['admin', 'super_admin']);
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to edit announcements.' };
  }

  const { error } = await supabase
    .from('announcements')
    .update({ title, body })
    .eq('id', id);
  if (error) return { error: error.message || 'Could not update the announcement.' };

  await createAuditLog('edit_announcement', 'announcement', id, { title });

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: 'Announcement updated.' };
}

export async function unpublishAnnouncement(announcementId: string) {
  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id, title')
    .eq('id', announcementId)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  try {
    if (existing.is_global) {
      await requireRole(['admin', 'super_admin']);
    } else if (existing.course_id) {
      await requireCourseAccess(existing.course_id);
    } else {
      await requireRole(['admin', 'super_admin']);
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to unpublish announcements.' };
  }

  const { error } = await supabase
    .from('announcements')
    .update({ published_at: null })
    .eq('id', announcementId);
  if (error) return { error: error.message || 'Could not unpublish the announcement.' };

  await createAuditLog('unpublish_announcement', 'announcement', announcementId, {
    title: existing.title,
  });

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: 'Announcement unpublished.' };
}
