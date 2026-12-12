import { createAdminClient } from '@/lib/supabase/server';
import { notExpiredFilter } from '@/lib/enrolments';

/**
 * In-app notification helper (Academy 2.0 Phase 3).
 *
 * ALL notification creation goes through the admin client. The only
 * notifications INSERT policy is `notifications_admin_insert`
 * (WITH CHECK is_admin()), so a user-scoped insert is rejected by RLS
 * and fails silently (plan B3.13). This helper is the single place
 * that writes notifications; callers never insert into the table
 * directly. No email is sent here — in-app only.
 *
 * Dedup (spec §5.4): every insert carries a deterministic `event_key`
 * (migration 03 added the column + unique partial index). Before
 * inserting, existing rows for the same (user, event_key) are read and
 * skipped, so a retried action never notifies the same user twice for
 * the same event.
 *
 * Preferences (spec §5.3): reply and announcement notifications
 * respect `notification_preferences` (default true when no row
 * exists). Admin/security notices (reports, moderation) bypass
 * preferences — they are platform policy, not an opt-in.
 */
export type NotificationCategory = 'reply' | 'announcement' | 'admin';

export type NotifyOptions = {
  /** 'reply' | 'announcement' honours preferences; 'admin' bypasses them. */
  category?: NotificationCategory;
  /**
   * Deterministic dedup key — one string shared by all recipients, or
   * a per-recipient key (e.g. `announcement:<id>:<userId>`).
   * When omitted, no dedup is applied (legacy callers only).
   */
  eventKey?: string | ((userId: string) => string);
};

function eventKeyFor(userId: string, eventKey?: NotifyOptions['eventKey']): string | null {
  if (!eventKey) return null;
  return typeof eventKey === 'function' ? eventKey(userId) : eventKey;
}

export async function notifyUsers(
  userIds: string[],
  notification: { title: string; body: string; link?: string | null },
  options: NotifyOptions = {}
): Promise<{ notified: number }> {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) return { notified: 0 };

  const title = notification.title.trim();
  const body = notification.body.trim();
  if (!title || !body) return { notified: 0 };

  const category: NotificationCategory = options.category ?? 'admin';

  try {
    const adminSupabase = await createAdminClient();

    // Preferences: skip recipients who opted out of this category.
    // No row = defaults (true). Admin/security notices bypass.
    let recipients = uniqueIds;
    if (category === 'reply' || category === 'announcement') {
      const column = category === 'reply' ? 'notify_on_reply' : 'notify_on_announcement';
      const { data: prefs } = await adminSupabase
        .from('notification_preferences')
        .select(`user_id, ${column}`)
        .in('user_id', uniqueIds);
      const optedOut = new Set(
        (prefs || [])
          .filter((p: Record<string, unknown>) => p[column] === false)
          .map((p: Record<string, unknown>) => p.user_id as string)
      );
      recipients = uniqueIds.filter((id) => !optedOut.has(id));
      if (recipients.length === 0) return { notified: 0 };
    }

    // Dedup: drop recipients who already have this event_key.
    const keys = new Map<string, string | null>();
    for (const id of recipients) keys.set(id, eventKeyFor(id, options.eventKey));
    const dedupKeys = [...keys.values()].filter((k): k is string => k !== null);
    if (dedupKeys.length > 0) {
      const { data: existing } = await adminSupabase
        .from('notifications')
        .select('user_id, event_key')
        .in('user_id', recipients)
        .in('event_key', dedupKeys);
      const seen = new Set(
        (existing || []).map((r: { user_id: string; event_key: string }) => `${r.user_id}|${r.event_key}`)
      );
      recipients = recipients.filter((id) => {
        const key = keys.get(id);
        return !key || !seen.has(`${id}|${key}`);
      });
      if (recipients.length === 0) return { notified: 0 };
    }

    const rows = recipients.map((userId) => ({
      user_id: userId,
      title: title.slice(0, 200),
      body: body.slice(0, 1000),
      link: notification.link ?? null,
      is_read: false,
      event_key: keys.get(userId) ?? null,
    }));

    // Insert in chunks so a large broadcast (e.g. a global
    // announcement to eligible students) stays a single logical write.
    const CHUNK = 200;
    let notified = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const { data, error } = await adminSupabase
        .from('notifications')
        .insert(rows.slice(i, i + CHUNK))
        .select('id');
      if (error) {
        // A duplicate racing past the pre-check is not a failure of
        // the action: the unique index rejected the second copy.
        if (error.code === '23505') {
          notified += 0;
          continue;
        }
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
      .eq('is_active', true)
      .or(notExpiredFilter());
    return [...new Set((data || []).map((r: { student_id: string }) => r.student_id))];
  } catch (err) {
    console.error('Failed to resolve enrolled students:', err);
    return [];
  }
}

/**
 * User ids of students eligible for General Academy Announcements
 * (spec §2.2): holders of >= 1 ACTIVE enrolment. Covers purchases,
 * manual and complimentary enrolments; a revoked/refunded enrolment
 * (is_active = false) loses eligibility. Suspended accounts
 * (profiles.is_active = false) are excluded. This REPLACES the old
 * getAllStudentIds (every student), which notified ineligible
 * students about announcements they could not read.
 */
export async function getEligibleStudentIds(): Promise<string[]> {
  try {
    const adminSupabase = await createAdminClient();
    const { data } = await adminSupabase
      .from('enrolments')
      .select('student_id')
      .eq('is_active', true)
      .or(notExpiredFilter());
    const ids = [...new Set((data || []).map((r: { student_id: string }) => r.student_id))];
    if (ids.length === 0) return [];
    // Suspended accounts are excluded (profiles.is_active = false).
    const { data: profiles } = await adminSupabase
      .from('profiles')
      .select('id')
      .in('id', ids)
      .eq('is_active', true);
    const active = new Set((profiles || []).map((p: { id: string }) => p.id));
    return ids.filter((id) => active.has(id));
  } catch (err) {
    console.error('Failed to resolve eligible students:', err);
    return [];
  }
}
