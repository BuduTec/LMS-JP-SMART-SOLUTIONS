import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getCaller } from '@/lib/roles';
import { notExpiredFilter } from '@/lib/enrolments';

/**
 * Shared community access checks (Academy 2.0 Phase 3).
 *
 * Every community read and write goes through these helpers first.
 * RLS policies are the backstop, never the front door.
 *
 * NOTE on course metadata: `courses` RLS only lets non-admins SELECT
 * `status = 'published'` rows, and the live JP courses are drafts, so
 * an enrolled student cannot read their own (draft) course row through
 * the user-scoped client. Course metadata (title, talk flag,
 * instructor) is therefore read with the admin client — but ONLY
 * after membership has been proven server-side, and only on the
 * server. Community CONTENT (posts, replies, reports) is always read
 * and written through the user-scoped client so RLS still gates it.
 * A non-member never reaches the metadata read: the membership check
 * runs first and returns `isMember: false` without fetching anything.
 */

export type CommunityCourseMeta = {
  id: string;
  title: string;
  talk_enabled: boolean;
  instructor_id: string | null;
  /** Course lifecycle status: 'draft' | 'published' | 'archived'. */
  status: string;
};

export type CommunityAccess = {
  userId: string;
  /** True when the caller is enrolled (active) or a moderator of the course. */
  isMember: boolean;
  /** True for super_admin / admin, the course instructor, or a manager. */
  isModerator: boolean;
  /** Null when the caller is not a member — no course facts leak. */
  course: CommunityCourseMeta | null;
  communitiesEnabled: boolean;
};

/** Server-side moderator check via the SECURITY DEFINER helper. */
export async function checkIsCourseModerator(courseId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('is_course_moderator', {
    p_course_id: courseId,
  });
  if (error) {
    console.error('is_course_moderator check failed:', error);
    return false;
  }
  return data === true;
}

/**
 * Explicit per-course manager check (spec §4.3): is the caller a row
 * in `community_moderators` for this course? This is deliberately
 * NARROWER than `is_course_moderator` (which also returns true for
 * admins and the course instructor). Announcement publishing uses
 * this check: instructors may NOT publish announcements (spec §4.4),
 * only admins or an explicitly authorised manager.
 */
export async function isExplicitCourseManager(courseId: string, userId: string): Promise<boolean> {
  try {
    const adminSupabase = await createAdminClient();
    const { data } = await adminSupabase
      .from('community_moderators')
      .select('id')
      .eq('course_id', courseId)
      .eq('user_id', userId)
      .maybeSingle();
    return Boolean(data);
  } catch (err) {
    console.error('isExplicitCourseManager check failed:', err);
    return false;
  }
}

/**
 * Full access context for one course community. Returns
 * `isMember: false` with `course: null` for a signed-in non-member —
 * callers render the "not enrolled" state from that, with no content.
 * Throws when there is no signed-in user (callers redirect to /login).
 */
export async function getCommunityAccess(courseId: string): Promise<CommunityAccess> {
  const caller = await getCaller();
  if (!caller) {
    throw new Error('Authentication required');
  }

  const supabase = await createClient();
  const { data: settings } = await supabase
    .from('platform_settings')
    .select('communities_enabled')
    .eq('id', 1)
    .maybeSingle();
  const communitiesEnabled = settings?.communities_enabled ?? false;

  // Suspended accounts (profiles.is_active = false) are denied
  // community access in this slice (spec §9 lifecycle). The platform
  // does not enforce is_active at sign-in or in layouts — that is a
  // documented platform-wide gap; the community slice enforces it.
  const { data: profile } = await supabase
    .from('profiles')
    .select('is_active')
    .eq('id', caller.userId)
    .maybeSingle();
  if (profile && profile.is_active === false) {
    return { userId: caller.userId, isMember: false, isModerator: false, course: null, communitiesEnabled };
  }

  // Membership: active, unexpired enrolment (own row, readable by the
  // student) OR moderator of this course. Checked BEFORE any course
  // metadata read. (Security fix, 11 Dec 2026: expiry is enforced.)
  const [{ data: enrolment }, isModerator] = await Promise.all([
    supabase
      .from('enrolments')
      .select('id')
      .eq('student_id', caller.userId)
      .eq('course_id', courseId)
      .eq('is_active', true)
      .or(notExpiredFilter())
      .maybeSingle(),
    checkIsCourseModerator(courseId),
  ]);
  const isMember = Boolean(enrolment) || isModerator;

  if (!isMember) {
    return { userId: caller.userId, isMember: false, isModerator, course: null, communitiesEnabled };
  }

  const adminSupabase = await createAdminClient();
  const { data: course } = await adminSupabase
    .from('courses')
    .select('id, title, talk_enabled, instructor_id, status')
    .eq('id', courseId)
    .single();

  if (!course) {
    return { userId: caller.userId, isMember: false, isModerator, course: null, communitiesEnabled };
  }

  return {
    userId: caller.userId,
    isMember: true,
    isModerator,
    course: {
      id: course.id,
      title: course.title,
      talk_enabled: course.talk_enabled ?? false,
      instructor_id: course.instructor_id ?? null,
      status: course.status ?? 'draft',
    },
    communitiesEnabled,
  };
}

/** Throws unless the caller is a member of the course community. */
export async function requireCommunityMember(courseId: string): Promise<CommunityAccess> {
  const access = await getCommunityAccess(courseId);
  if (!access.isMember || !access.course) {
    throw new Error('You are not enrolled in this course.');
  }
  return access;
}

/** Throws unless the caller may moderate the course community. */
export async function requireCommunityModerator(courseId: string): Promise<CommunityAccess> {
  const access = await getCommunityAccess(courseId);
  if (!access.isModerator || !access.course) {
    throw new Error('You do not have permission to moderate this community.');
  }
  return access;
}

/**
 * Per-user rate limit for community posting (Phase 3 rule):
 * max 10 posts + replies per user per 10 minutes, plus a 30-second
 * gap between consecutive posts/replies by the same user. Counts the
 * author's own rows server-side via the admin client; the count itself
 * is never returned to the caller, only pass/fail with a message.
 */
export async function checkPostRateLimit(
  userId: string
): Promise<{ allowed: boolean; message?: string }> {
  const adminSupabase = await createAdminClient();
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();

  const [{ count: postCount }, { count: replyCount }, { data: latestPost }, { data: latestReply }] =
    await Promise.all([
      adminSupabase
        .from('community_posts')
        .select('id', { count: 'exact', head: true })
        .eq('author_id', userId)
        .gte('created_at', tenMinutesAgo),
      adminSupabase
        .from('community_replies')
        .select('id', { count: 'exact', head: true })
        .eq('author_id', userId)
        .gte('created_at', tenMinutesAgo),
      adminSupabase
        .from('community_posts')
        .select('created_at')
        .eq('author_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      adminSupabase
        .from('community_replies')
        .select('created_at')
        .eq('author_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  if ((postCount ?? 0) + (replyCount ?? 0) >= 10) {
    return {
      allowed: false,
      message: 'You have posted too quickly. Please wait a few minutes before posting again (max 10 posts or replies every 10 minutes).',
    };
  }

  const latest = [latestPost?.created_at, latestReply?.created_at]
    .filter(Boolean)
    .sort()
    .pop();
  if (latest && Date.now() - new Date(latest as string).getTime() < 30 * 1000) {
    return {
      allowed: false,
      message: 'Please wait 30 seconds between posts or replies.',
    };
  }

  return { allowed: true };
}

/** Display names for a set of profile ids (members-only pages only). */
export async function getAuthorNames(userIds: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (unique.length === 0) return {};
  try {
    const adminSupabase = await createAdminClient();
    const { data } = await adminSupabase
      .from('profiles')
      .select('id, full_name, email')
      .in('id', unique);
    const names: Record<string, string> = {};
    for (const p of data || []) {
      names[p.id] = p.full_name || p.email || 'Student';
    }
    return names;
  } catch (err) {
    console.error('Failed to resolve author names:', err);
    return {};
  }
}
