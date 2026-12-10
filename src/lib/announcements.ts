import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getCaller } from '@/lib/roles';
import { notExpiredFilter } from '@/lib/enrolments';

/**
 * Announcement eligibility + read tracking (spec §2.2 / §2.5).
 *
 * Eligibility rule (derived from the verified enrolment architecture):
 * a user may read General Academy Announcements iff they hold >= 1
 * ACTIVE enrolment, or are staff who may read them (admin /
 * super_admin / instructor — instructors may READ, only publishing is
 * restricted, spec §4.4). Suspended accounts (profiles.is_active =
 * false) are denied in this slice. The database RLS policy
 * `announcements_eligible_read` enforces the same rule; this helper
 * mirrors it server-side so pages can gate UI (unread counts, empty
 * states) without leaking rows.
 */

export type AnnouncementEligibility = {
  userId: string;
  /** May read global announcements. */
  eligible: boolean;
  /** Admin / super_admin / instructor. */
  isStaff: boolean;
  /** Suspended account. */
  suspended: boolean;
  /** Course ids with an active enrolment (course announcements). */
  enrolledCourseIds: string[];
};

export async function getAnnouncementEligibility(): Promise<AnnouncementEligibility | null> {
  const caller = await getCaller();
  if (!caller) return null;

  const adminSupabase = await createAdminClient();
  const { data: profile } = await adminSupabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', caller.userId)
    .single();
  const suspended = profile?.is_active === false;
  const isStaff = ['admin', 'super_admin', 'instructor'].includes(profile?.role ?? '');

  const { data: enrolments } = await adminSupabase
    .from('enrolments')
    .select('course_id')
    .eq('student_id', caller.userId)
    .eq('is_active', true)
    .or(notExpiredFilter());
  const enrolledCourseIds = [...new Set((enrolments || []).map((e: { course_id: string }) => e.course_id))];

  return {
    userId: caller.userId,
    eligible: !suspended && (isStaff || enrolledCourseIds.length > 0),
    isStaff,
    suspended,
    enrolledCourseIds,
  };
}

/**
 * Unread count for the caller: eligible published, non-archived
 * announcements minus the ones they have marked read. Read status is
 * individual (one row per student in `announcement_reads`).
 */
export async function getUnreadAnnouncementCount(): Promise<number> {
  const eligibility = await getAnnouncementEligibility();
  if (!eligibility || !eligibility.eligible) return 0;

  const supabase = await createClient();
  const now = new Date().toISOString();
  // RLS (announcements_eligible_read) already restricts this query to
  // published rows the caller may read; the extra filters are the
  // student-feed rules (published now, not archived).
  const { data: announcements } = await supabase
    .from('announcements')
    .select('id')
    .not('published_at', 'is', null)
    .lte('published_at', now)
    .eq('is_archived', false);
  const ids = (announcements || []).map((a: { id: string }) => a.id);
  if (ids.length === 0) return 0;

  const { data: reads } = await supabase
    .from('announcement_reads')
    .select('announcement_id')
    .eq('user_id', eligibility.userId)
    .in('announcement_id', ids);
  const readIds = new Set((reads || []).map((r: { announcement_id: string }) => r.announcement_id));
  return ids.filter((id) => !readIds.has(id)).length;
}

/** Read counts per announcement (admin statistics, spec §8.1). */
export async function getAnnouncementReadCounts(
  announcementIds: string[]
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  if (announcementIds.length === 0) return counts;
  try {
    const adminSupabase = await createAdminClient();
    const { data } = await adminSupabase
      .from('announcement_reads')
      .select('announcement_id')
      .in('announcement_id', announcementIds);
    for (const row of data || []) {
      const id = (row as { announcement_id: string }).announcement_id;
      counts[id] = (counts[id] ?? 0) + 1;
    }
  } catch (err) {
    console.error('Failed to resolve announcement read counts:', err);
  }
  return counts;
}

/**
 * Recent discussions from the caller's enrolled courses (spec §13):
 * latest 5 posts across enrolled courses, with course name + link.
 * Suspended accounts and users with no enrolments get an empty list.
 */
export async function getRecentDiscussions(
  limit = 5
): Promise<{ id: string; course_id: string; courseTitle: string; title: string; created_at: string }[]> {
  const eligibility = await getAnnouncementEligibility();
  if (!eligibility || eligibility.suspended || eligibility.enrolledCourseIds.length === 0) return [];
  try {
    const adminSupabase = await createAdminClient();
    const { data: posts } = await adminSupabase
      .from('community_posts')
      .select('id, course_id, title, created_at')
      .in('course_id', eligibility.enrolledCourseIds)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (!posts || posts.length === 0) return [];
    const { data: courses } = await adminSupabase
      .from('courses')
      .select('id, title')
      .in('id', [...new Set(posts.map((p: { course_id: string }) => p.course_id))]);
    const titles = new Map((courses || []).map((c: { id: string; title: string }) => [c.id, c.title]));
    return posts.map((p: { id: string; course_id: string; title: string; created_at: string }) => ({
      id: p.id,
      course_id: p.course_id,
      courseTitle: titles.get(p.course_id) ?? 'Course',
      title: p.title,
      created_at: p.created_at,
    }));
  } catch (err) {
    console.error('Failed to resolve recent discussions:', err);
    return [];
  }
}
