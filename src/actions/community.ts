'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { requireRole } from '@/lib/roles';
import { createAuditLog } from '@/actions/admin';
import {
  requireCommunityMember,
  requireCommunityModerator,
  checkPostRateLimit,
  getCommunityAccess,
} from '@/lib/community';
import { notifyUsers, getCourseStaffUserIds } from '@/lib/notifications';

/**
 * Community server actions (Academy 2.0 Phase 3).
 *
 * - Every action checks sign-in + enrolment/moderation server-side
 *   FIRST (via src/lib/community.ts). RLS policies are the backstop.
 * - Posts/replies are inserted/deleted through the user-scoped client
 *   so the talk-enabled + lock + membership RLS rules still apply.
 * - Notifications and audit rows go through the admin client (the
 *   only INSERT path RLS allows for those tables).
 * - Text only: no file uploads anywhere in this slice.
 */

type ActionState = { error?: string; success?: string } | null;

const MAX_TITLE = 200;
const MAX_BODY = 5000;
const MAX_REASON = 500;

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

/** Notify the course instructor + admins about community activity. */
async function notifyStaff(
  courseId: string,
  title: string,
  body: string,
  link: string,
  excludeUserId?: string
) {
  const staffIds = (await getCourseStaffUserIds(courseId)).filter((id) => id !== excludeUserId);
  await notifyUsers(staffIds, { title, body, link });
}

export async function createPost(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const courseId = String(formData.get('courseId') ?? '');
  const title = cleanText(formData.get('title'), MAX_TITLE);
  const body = cleanText(formData.get('body'), MAX_BODY);

  if (!courseId) return { error: 'Course is required.' };
  if (!title) return { error: 'A title is required.' };
  if (!body) return { error: 'Write something to post.' };

  let access;
  try {
    access = await requireCommunityMember(courseId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You are not enrolled in this course.' };
  }

  // requireCommunityMember throws unless the course is present, but
  // narrow the type explicitly for the compiler.
  const course = access.course;
  if (!course) return { error: 'You are not enrolled in this course.' };

  // Talk OFF blocks every post (students and staff alike — staff use
  // announcements while talk is off). Re-checked server-side; the
  // hidden composer is never the enforcement.
  if (!course.talk_enabled) {
    return { error: 'Discussion is off for this course — announcements only.' };
  }

  const rate = await checkPostRateLimit(access.userId);
  if (!rate.allowed) return { error: rate.message };

  const supabase = await createClient();
  const { data: post, error } = await supabase
    .from('community_posts')
    .insert({ course_id: courseId, author_id: access.userId, title, body })
    .select('id')
    .single();

  if (error || !post) {
    return { error: error?.message || 'Could not create the post.' };
  }

  await notifyStaff(
    courseId,
    `New discussion in ${course.title}`,
    `${title} — a new post was added to the ${course.title} community.`,
    `/admin/communities/${courseId}`,
    access.userId
  );

  revalidatePath(`/student/community/${courseId}`);
  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Your post was published.' };
}

export async function createReply(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const postId = String(formData.get('postId') ?? '');
  const courseId = String(formData.get('courseId') ?? '');
  const body = cleanText(formData.get('body'), MAX_BODY);

  if (!postId || !courseId) return { error: 'Post is required.' };
  if (!body) return { error: 'Write a reply first.' };

  let access;
  try {
    access = await requireCommunityMember(courseId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You are not enrolled in this course.' };
  }

  const course = access.course;
  if (!course) return { error: 'You are not enrolled in this course.' };

  if (!course.talk_enabled) {
    return { error: 'Discussion is off for this course — announcements only.' };
  }

  // Re-check the parent post is not locked, server-side (RLS also
  // enforces this, but the action must refuse before it writes).
  const supabase = await createClient();
  const { data: parent } = await supabase
    .from('community_posts')
    .select('id, course_id, author_id, title, is_locked')
    .eq('id', postId)
    .single();

  if (!parent || parent.course_id !== courseId) {
    return { error: 'That post no longer exists.' };
  }
  if (parent.is_locked) {
    return { error: 'This discussion is locked — no new replies can be added.' };
  }

  const rate = await checkPostRateLimit(access.userId);
  if (!rate.allowed) return { error: rate.message };

  const { error } = await supabase
    .from('community_replies')
    .insert({ post_id: postId, author_id: access.userId, body });

  if (error) {
    return { error: error.message || 'Could not add the reply.' };
  }

  // Notify the post author (unless they replied to themselves).
  if (parent.author_id && parent.author_id !== access.userId) {
    await notifyUsers([parent.author_id], {
      title: `New reply in ${course.title}`,
      body: `Someone replied to your post “${parent.title}”.`,
      link: `/student/community/${courseId}/${postId}`,
    });
  }

  revalidatePath(`/student/community/${courseId}/${postId}`);
  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Your reply was posted.' };
}

export async function deletePost(postId: string, courseId: string) {
  let access;
  try {
    access = await getCommunityAccess(courseId);
  } catch {
    return { error: 'Authentication required.' };
  }
  if (!access.isMember || !access.course) {
    return { error: 'You are not enrolled in this course.' };
  }

  const supabase = await createClient();
  const { data: post } = await supabase
    .from('community_posts')
    .select('id, author_id, title')
    .eq('id', postId)
    .single();
  if (!post) return { error: 'That post no longer exists.' };

  const isAuthor = post.author_id === access.userId;
  if (!isAuthor && !access.isModerator) {
    return { error: 'You can only delete your own posts.' };
  }

  const { error } = await supabase.from('community_posts').delete().eq('id', postId);
  if (error) return { error: error.message || 'Could not delete the post.' };

  // Moderation removal of someone else's post is audit-logged.
  if (access.isModerator && !isAuthor) {
    await createAuditLog('moderate_delete_post', 'community_post', postId, {
      course_id: courseId,
      title: post.title,
    });
  }

  revalidatePath(`/student/community/${courseId}`);
  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Post deleted.' };
}

export async function deleteReply(replyId: string, courseId: string) {
  let access;
  try {
    access = await getCommunityAccess(courseId);
  } catch {
    return { error: 'Authentication required.' };
  }
  if (!access.isMember || !access.course) {
    return { error: 'You are not enrolled in this course.' };
  }

  const supabase = await createClient();
  const { data: reply } = await supabase
    .from('community_replies')
    .select('id, author_id, post_id')
    .eq('id', replyId)
    .single();
  if (!reply) return { error: 'That reply no longer exists.' };

  const isAuthor = reply.author_id === access.userId;
  if (!isAuthor && !access.isModerator) {
    return { error: 'You can only delete your own replies.' };
  }

  const { error } = await supabase.from('community_replies').delete().eq('id', replyId);
  if (error) return { error: error.message || 'Could not delete the reply.' };

  if (access.isModerator && !isAuthor) {
    await createAuditLog('moderate_delete_reply', 'community_reply', replyId, {
      course_id: courseId,
      post_id: reply.post_id,
    });
  }

  revalidatePath(`/student/community/${courseId}/${reply.post_id}`);
  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Reply deleted.' };
}

export async function pinPost(postId: string, courseId: string) {
  try {
    await requireCommunityModerator(courseId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to moderate this community.' };
  }

  const supabase = await createClient();
  const { data: post } = await supabase
    .from('community_posts')
    .select('id, title, is_pinned')
    .eq('id', postId)
    .single();
  if (!post) return { error: 'That post no longer exists.' };

  const { error } = await supabase
    .from('community_posts')
    .update({ is_pinned: !post.is_pinned })
    .eq('id', postId);
  if (error) return { error: error.message || 'Could not change the pin.' };

  await createAuditLog(post.is_pinned ? 'moderate_unpin_post' : 'moderate_pin_post', 'community_post', postId, {
    course_id: courseId,
    title: post.title,
  });

  revalidatePath(`/student/community/${courseId}`);
  revalidatePath(`/student/community/${courseId}/${postId}`);
  revalidatePath(`/admin/communities/${courseId}`);
  return { success: post.is_pinned ? 'Post unpinned.' : 'Post pinned.' };
}

export async function lockPost(postId: string, courseId: string) {
  try {
    await requireCommunityModerator(courseId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You do not have permission to moderate this community.' };
  }

  const supabase = await createClient();
  const { data: post } = await supabase
    .from('community_posts')
    .select('id, title, is_locked')
    .eq('id', postId)
    .single();
  if (!post) return { error: 'That post no longer exists.' };

  const { error } = await supabase
    .from('community_posts')
    .update({ is_locked: !post.is_locked })
    .eq('id', postId);
  if (error) return { error: error.message || 'Could not change the lock.' };

  await createAuditLog(post.is_locked ? 'moderate_unlock_post' : 'moderate_lock_post', 'community_post', postId, {
    course_id: courseId,
    title: post.title,
  });

  revalidatePath(`/student/community/${courseId}`);
  revalidatePath(`/student/community/${courseId}/${postId}`);
  revalidatePath(`/admin/communities/${courseId}`);
  return { success: post.is_locked ? 'Discussion unlocked.' : 'Discussion locked.' };
}

async function reportContent(
  kind: 'post' | 'reply',
  targetId: string,
  courseId: string,
  reason: string
): Promise<ActionState> {
  let access;
  try {
    access = await requireCommunityMember(courseId);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'You are not enrolled in this course.' };
  }

  const course = access.course;
  if (!course) return { error: 'You are not enrolled in this course.' };

  const supabase = await createClient();

  if (kind === 'post') {
    const { data: post } = await supabase
      .from('community_posts')
      .select('id, title')
      .eq('id', targetId)
      .single();
    if (!post) return { error: 'That post no longer exists.' };
    const { error } = await supabase.from('community_reports').insert({
      post_id: targetId,
      reply_id: null,
      reporter_id: access.userId,
      reason,
    });
    if (error) return { error: error.message || 'Could not submit the report.' };
    await notifyStaff(
      courseId,
      `Report in ${course.title}`,
      `A post (“${post.title}”) was reported: ${reason}`,
      `/admin/communities/${courseId}`,
      access.userId
    );
  } else {
    const { data: reply } = await supabase
      .from('community_replies')
      .select('id, post_id')
      .eq('id', targetId)
      .single();
    if (!reply) return { error: 'That reply no longer exists.' };
    const { error } = await supabase.from('community_reports').insert({
      post_id: null,
      reply_id: targetId,
      reporter_id: access.userId,
      reason,
    });
    if (error) return { error: error.message || 'Could not submit the report.' };
    await notifyStaff(
      courseId,
      `Report in ${course.title}`,
      `A reply was reported: ${reason}`,
      `/admin/communities/${courseId}`,
      access.userId
    );
  }

  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Thank you — the report was sent to the course moderators.' };
}

export async function reportPost(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const postId = String(formData.get('postId') ?? '');
  const courseId = String(formData.get('courseId') ?? '');
  const reason = cleanText(formData.get('reason'), MAX_REASON);
  if (!postId || !courseId) return { error: 'Post is required.' };
  if (!reason) return { error: 'Please say why you are reporting this post.' };
  return reportContent('post', postId, courseId, reason);
}

export async function reportReply(prevState: ActionState, formData: FormData): Promise<ActionState> {
  const replyId = String(formData.get('replyId') ?? '');
  const courseId = String(formData.get('courseId') ?? '');
  const reason = cleanText(formData.get('reason'), MAX_REASON);
  if (!replyId || !courseId) return { error: 'Reply is required.' };
  if (!reason) return { error: 'Please say why you are reporting this reply.' };
  return reportContent('reply', replyId, courseId, reason);
}

export async function addManager(prevState: ActionState, formData: FormData): Promise<ActionState> {
  await requireRole(['admin', 'super_admin']);

  const courseId = String(formData.get('courseId') ?? '');
  const email = String(formData.get('email') ?? '').trim().toLowerCase();
  if (!courseId) return { error: 'Course is required.' };
  if (!email) return { error: 'Enter the manager’s email address.' };

  // Look the account up by email via the admin client (profiles holds
  // the auth email; a manager must already have an Academy account).
  const adminSupabase = await createAdminClient();
  const { data: profile } = await adminSupabase
    .from('profiles')
    .select('id, email, full_name, role')
    .eq('email', email)
    .maybeSingle();

  if (!profile) {
    return { error: `No Academy account exists for ${email}. The person must sign up first.` };
  }

  const supabase = await createClient();
  const { error } = await supabase.from('community_moderators').insert({
    course_id: courseId,
    user_id: profile.id,
  });

  if (error) {
    if (error.code === '23505') {
      return { error: `${email} is already a manager of this course.` };
    }
    return { error: error.message || 'Could not add the manager.' };
  }

  await createAuditLog('add_community_manager', 'community_moderator', profile.id, {
    course_id: courseId,
    email: profile.email,
  });

  revalidatePath(`/admin/communities/${courseId}`);
  return { success: `${profile.full_name || profile.email} is now a manager of this course.` };
}

export async function removeManager(courseId: string, userId: string) {
  await requireRole(['admin', 'super_admin']);

  const supabase = await createClient();
  const { error } = await supabase
    .from('community_moderators')
    .delete()
    .eq('course_id', courseId)
    .eq('user_id', userId);

  if (error) return { error: error.message || 'Could not remove the manager.' };

  await createAuditLog('remove_community_manager', 'community_moderator', userId, {
    course_id: courseId,
  });

  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Manager removed.' };
}

export async function resolveReport(reportId: string, courseId: string) {
  await requireRole(['admin', 'super_admin']);

  const supabase = await createClient();
  const { error } = await supabase.from('community_reports').delete().eq('id', reportId);
  if (error) return { error: error.message || 'Could not resolve the report.' };

  await createAuditLog('resolve_community_report', 'community_report', reportId, {
    course_id: courseId,
  });

  revalidatePath(`/admin/communities/${courseId}`);
  return { success: 'Report resolved.' };
}
