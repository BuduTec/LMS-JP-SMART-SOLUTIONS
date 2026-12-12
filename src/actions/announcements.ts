'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { requireRole, getCaller } from '@/lib/roles';
import { isExplicitCourseManager } from '@/lib/community';
import { notifyUsers, getEligibleStudentIds, getEnrolledStudentIds } from '@/lib/notifications';
import { writeAuditLog } from '@/lib/audit';

/**
 * Announcement server actions (Academy 2.0 Phase 3, spec §2).
 *
 * Publishing permissions (spec §2.3/§4, enforced server-side AND by
 * the rewritten RLS policies in migration 03):
 * - Global announcements: super_admin / admin ONLY.
 * - Course announcements: super_admin / admin, OR an explicitly
 *   authorised community manager (a `community_moderators` row for
 *   that course, spec §4.3). Instructors may NOT publish announcements
 *   (spec §4.4) — this overrides the roadmap's "instructor publishes
 *   course notices". Instructors may READ global announcements.
 * - Publishing notifies in-app: global → ELIGIBLE students only
 *   (>= 1 active enrolment); course → enrolled students only.
 * - NO email is sent here (no Resend wiring in this slice; do not
 *   touch src/lib/email.ts).
 *
 * Lifecycle (spec §2.4): draft = published_at NULL; publish sets
 * published_at = now(); schedule sets a future published_at (hidden
 * until then); pin/unpin via is_pinned; archive/unarchive via
 * is_archived; delete requires the confirm step in the UI.
 */

type ActionState = { error?: string; success?: string } | null;

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

/** Throws unless the caller may publish for this scope. */
async function requireAnnouncementPublish(
  isGlobal: boolean,
  courseId: string | null
): Promise<{ userId: string }> {
  const caller = await getCaller();
  if (!caller) throw new Error('Authentication required.');
  if (isGlobal) {
    await requireRole(['admin', 'super_admin']);
    return { userId: caller.userId };
  }
  if (!courseId) throw new Error('Choose a course for a course announcement, or tick “Global”.');
  if (caller.role === 'admin' || caller.role === 'super_admin') {
    return { userId: caller.userId };
  }
  const isManager = await isExplicitCourseManager(courseId, caller.userId);
  if (!isManager) {
    throw new Error(
      'Only an administrator or an authorised manager of this course can publish its announcements.'
    );
  }
  return { userId: caller.userId };
}

async function notifyForAnnouncement(
  announcementId: string,
  isGlobal: boolean,
  courseId: string | null,
  title: string,
  body: string
) {
  const userIds = isGlobal
    ? await getEligibleStudentIds()
    : courseId
      ? await getEnrolledStudentIds(courseId)
      : [];
  await notifyUsers(
    userIds,
    {
      title: isGlobal ? `Announcement: ${title}` : title,
      body: body.slice(0, 500),
      link: '/student/announcements',
    },
    {
      category: 'announcement',
      eventKey: (userId: string) => `announcement:${announcementId}:${userId}`,
    }
  );
}

export async function publishAnnouncement(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const title = cleanText(formData.get('title'), 200);
  const body = cleanText(formData.get('body'), 5000);
  const isGlobal = formData.get('isGlobal') === 'on';
  const courseId = String(formData.get('courseId') ?? '') || null;
  const mode = String(formData.get('mode') ?? 'publish');
  const scheduledAtRaw = String(formData.get('scheduledAt') ?? '').trim();
  const isPinned = formData.get('isPinned') === 'on';

  if (!title) return { error: 'A title is required.' };
  if (!body) return { error: 'Write the announcement first.' };
  if (isGlobal && courseId) {
    return { error: 'An announcement is either global or for one course, not both.' };
  }
  if (!isGlobal && !courseId) {
    return { error: 'Choose a course for a course announcement, or tick “Global”.' };
  }

  // published_at: publish now, draft (NULL), or a future schedule.
  let publishedAt: string | null = new Date().toISOString();
  if (mode === 'draft') {
    publishedAt = null;
  } else if (mode === 'schedule') {
    const scheduled = new Date(scheduledAtRaw);
    if (Number.isNaN(scheduled.getTime()) || scheduled.getTime() <= Date.now()) {
      return { error: 'Pick a future date and time to schedule this announcement.' };
    }
    publishedAt = scheduled.toISOString();
  }

  let caller: { userId: string };
  try {
    caller = await requireAnnouncementPublish(isGlobal, courseId);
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
      published_at: publishedAt,
      is_pinned: isPinned,
      is_archived: false,
    })
    .select('id')
    .single();

  if (error || !announcement) {
    return { error: error?.message || 'Could not publish the announcement.' };
  }

  await Promise.race([writeAuditLog(caller.userId, 'publish_announcement', 'announcement', announcement.id, {
    title,
    is_global: isGlobal,
    course_id: courseId,
    mode,
  }), new Promise((resolve) => setTimeout(resolve, 5000))]);

  // Notify only when the announcement is actually visible now.
  // Drafts and scheduled items notify when they are published.
  if (publishedAt && new Date(publishedAt).getTime() <= Date.now()) {
    await Promise.race([notifyForAnnouncement(announcement.id, isGlobal, courseId, title, body), new Promise((resolve) => setTimeout(resolve, 5000))]);
  }

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return {
    success:
      mode === 'draft'
        ? 'Draft saved.'
        : mode === 'schedule'
          ? 'Announcement scheduled.'
          : 'Announcement published.',
  };
}

export async function editAnnouncement(
  prevState: ActionState,
  formData: FormData
): Promise<ActionState> {
  const id = String(formData.get('id') ?? '');
  const title = cleanText(formData.get('title'), 200);
  const body = cleanText(formData.get('body'), 5000);
  const isPinned = formData.get('isPinned') === 'on';
  const scheduledAtRaw = String(formData.get('scheduledAt') ?? '').trim();

  if (!id) return { error: 'Announcement is required.' };
  if (!title) return { error: 'A title is required.' };
  if (!body) return { error: 'Write the announcement first.' };

  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id, published_at')
    .eq('id', id)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  let caller: { userId: string };
  try {
    caller = await requireAnnouncementPublish(existing.is_global, existing.course_id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to edit announcements.' };
  }

  // Editing may change the schedule (empty = draft, a future value =
  // scheduled, a past value keeps the current publication). The scope
  // (global vs course) is fixed at creation and never edited here.
  let publishedAt: string | null | undefined;
  if (scheduledAtRaw) {
    const scheduled = new Date(scheduledAtRaw);
    if (Number.isNaN(scheduled.getTime())) {
      return { error: 'That scheduled date is not valid.' };
    }
    publishedAt = scheduled.toISOString();
  }

  const updates: Record<string, unknown> = { title, body, is_pinned: isPinned };
  if (publishedAt !== undefined) updates.published_at = publishedAt;

  const { error } = await supabase.from('announcements').update(updates).eq('id', id);
  if (error) return { error: error.message || 'Could not update the announcement.' };

  await writeAuditLog(caller.userId, 'edit_announcement', 'announcement', id, { title });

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

  let caller: { userId: string };
  try {
    caller = await requireAnnouncementPublish(existing.is_global, existing.course_id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to unpublish announcements.' };
  }

  const { error } = await supabase
    .from('announcements')
    .update({ published_at: null })
    .eq('id', announcementId);
  if (error) return { error: error.message || 'Could not unpublish the announcement.' };

  await writeAuditLog(caller.userId, 'unpublish_announcement', 'announcement', announcementId, {
    title: existing.title,
  });

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: 'Announcement unpublished (now a draft).' };
}

/** Publish a draft / scheduled announcement now, and notify its audience. */
export async function publishAnnouncementNow(announcementId: string) {
  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id, title, body, published_at')
    .eq('id', announcementId)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  let caller: { userId: string };
  try {
    caller = await requireAnnouncementPublish(existing.is_global, existing.course_id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to publish announcements.' };
  }

  const { error } = await supabase
    .from('announcements')
    .update({ published_at: new Date().toISOString() })
    .eq('id', announcementId);
  if (error) return { error: error.message || 'Could not publish the announcement.' };

  await Promise.race([writeAuditLog(caller.userId, 'publish_announcement', 'announcement', announcementId, {
    title: existing.title,
    is_global: existing.is_global,
    course_id: existing.course_id,
    mode: 'publish-now',
  }), new Promise((resolve) => setTimeout(resolve, 5000))]);
  await notifyForAnnouncement(
    announcementId,
    existing.is_global,
    existing.course_id,
    existing.title,
    existing.body
  );

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: 'Announcement published.' };
}

export async function setAnnouncementPinned(announcementId: string, pinned: boolean) {
  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id, title')
    .eq('id', announcementId)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  try {
    await requireAnnouncementPublish(existing.is_global, existing.course_id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to manage announcements.' };
  }

  const { error } = await supabase
    .from('announcements')
    .update({ is_pinned: pinned })
    .eq('id', announcementId);
  if (error) return { error: error.message || 'Could not change the pin.' };

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: pinned ? 'Announcement pinned.' : 'Announcement unpinned.' };
}

export async function setAnnouncementArchived(announcementId: string, archived: boolean) {
  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id, title')
    .eq('id', announcementId)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  let caller: { userId: string };
  try {
    caller = await requireAnnouncementPublish(existing.is_global, existing.course_id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to manage announcements.' };
  }

  const { error } = await supabase
    .from('announcements')
    .update({ is_archived: archived })
    .eq('id', announcementId);
  if (error) return { error: error.message || 'Could not change the archive state.' };

  await writeAuditLog(caller.userId, archived ? 'archive_announcement' : 'unarchive_announcement', 'announcement', announcementId, {
    title: existing.title,
  });

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: archived ? 'Announcement archived.' : 'Announcement restored from archive.' };
}

/** Delete an announcement. The UI asks for confirmation first. */
export async function deleteAnnouncement(announcementId: string) {
  const supabase = await createClient();
  const { data: existing } = await supabase
    .from('announcements')
    .select('id, is_global, course_id, title')
    .eq('id', announcementId)
    .single();
  if (!existing) return { error: 'That announcement no longer exists.' };

  let caller: { userId: string };
  try {
    caller = await requireAnnouncementPublish(existing.is_global, existing.course_id);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to delete announcements.' };
  }

  const { error } = await supabase.from('announcements').delete().eq('id', announcementId);
  if (error) return { error: error.message || 'Could not delete the announcement.' };

  await writeAuditLog(caller.userId, 'delete_announcement', 'announcement', announcementId, {
    title: existing.title,
  });

  revalidatePath('/admin/announcements');
  revalidatePath('/student/announcements');
  return { success: 'Announcement deleted.' };
}

/** Read tracking (spec §2.5): one row per (announcement, student). */
export async function markAnnouncementRead(announcementId: string) {
  const caller = await getCaller();
  if (!caller) return { error: 'Authentication required.' };
  if (!announcementId) return { error: 'Announcement is required.' };

  const supabase = await createClient();
  // RLS (announcement_reads_own_insert) allows only the caller's own
  // row; ON CONFLICT DO NOTHING makes re-reads a no-op. The select
  // first checks the announcement is one the caller may read, so a
  // guessed id for an announcement outside their audience fails.
  const { data: announcement } = await supabase
    .from('announcements')
    .select('id')
    .eq('id', announcementId)
    .not('published_at', 'is', null)
    .lte('published_at', new Date().toISOString())
    .single();
  if (!announcement) return { error: 'That announcement is not available to you.' };

  const { error } = await supabase.from('announcement_reads').insert({
    announcement_id: announcementId,
    user_id: caller.userId,
  });
  // 23505 = already read (unique pair); not an error for the caller.
  if (error && error.code !== '23505') {
    return { error: error.message || 'Could not mark the announcement as read.' };
  }

  revalidatePath('/student/announcements');
  revalidatePath('/student/dashboard');
  return { success: 'Marked as read.' };
}

