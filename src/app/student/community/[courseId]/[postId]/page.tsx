import React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCommunityAccess, getAuthorNames } from '@/lib/community';
import { ReplyComposer, ReportForm } from '@/components/community/CommunityForms';
import { EditPostToggle, EditReplyToggle, ReplyToReply } from '@/components/community/CommunityDetail';
import { deletePost, deleteReply, restorePost, restoreReply, pinPost, lockPost, markAnswered } from '@/actions/community';
import { formatBody } from '@/lib/format';
import { Card, CardContent } from '@/components/ui/card';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pin, Lock, ArrowLeft, Trash2, Megaphone, CheckCircle2, RotateCcw } from 'lucide-react';
import type { Metadata } from 'next';

// Communities are enrolment-gated and must never appear in search results.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const REPLIES_PER_PAGE = 20;

interface PostDetailPageProps {
  params: Promise<{ courseId: string; postId: string }>;
  searchParams: Promise<{ page?: string }>;
}

export default async function StudentCommunityPostPage({ params, searchParams }: PostDetailPageProps) {
  const { courseId, postId } = await params;
  const { page } = await searchParams;
  const pageNum = Math.max(1, parseInt(page || '1', 10) || 1);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const access = await getCommunityAccess(courseId);

  if (!access.communitiesEnabled) {
    return (
      <div className="max-w-2xl mx-auto py-16 text-center space-y-3">
        <h1 className="text-xl font-extrabold text-jpdark">Communities are currently disabled</h1>
        <p className="text-xs text-jpmuted">Course communities have been turned off by the administrator.</p>
        <Link href="/student/dashboard" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex">
          Back to Dashboard
        </Link>
      </div>
    );
  }

  // Non-members see this state and NOTHING else: no post title, body,
  // replies or member list — even if they guess a post id.
  if (!access.isMember || !access.course) {
    return (
      <div className="max-w-2xl mx-auto py-16 text-center space-y-3">
        <Lock className="h-10 w-10 text-jpmuted mx-auto" />
        <h1 className="text-xl font-extrabold text-jpdark">You’re not enrolled in this course</h1>
        <p className="text-xs text-jpmuted leading-relaxed">
          This community is private to students enrolled in the course.
        </p>
        <Link href="/courses" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex">
          Browse Courses
        </Link>
      </div>
    );
  }

  const course = access.course;
  const archived = course.status === 'archived';

  // Post + replies through the user-scoped client (RLS: members only).
  // Moderators can also read a soft-deleted post (to restore it).
  const { data: post } = await supabase
    .from('community_posts')
    .select('id, course_id, author_id, title, body, is_pinned, is_locked, is_answered, accepted_reply_id, deleted_at, created_at, updated_at')
    .eq('id', postId)
    .eq('course_id', course.id)
    .single();
  if (!post) notFound();
  // A removed post renders nothing for non-moderators (RLS hides it
  // from them, so this branch only triggers for moderators).
  if (post.deleted_at && !access.isModerator) notFound();

  const from = (pageNum - 1) * REPLIES_PER_PAGE;
  const { data: repliesData, count: replyCount } = await supabase
    .from('community_replies')
    .select('id, post_id, author_id, body, parent_reply_id, deleted_at, created_at, updated_at', { count: 'exact' })
    .eq('post_id', post.id)
    .order('created_at', { ascending: true })
    .range(from, from + REPLIES_PER_PAGE - 1);
  const replies = repliesData || [];
  const totalReplyPages = Math.max(1, Math.ceil((replyCount ?? 0) / REPLIES_PER_PAGE));

  const authorNames = await getAuthorNames([
    post.author_id,
    ...replies.map((r: any) => r.author_id),
  ]);

  const isAuthor = post.author_id === access.userId;
  const canDeletePost = isAuthor || access.isModerator;
  const canMarkAnswered = isAuthor || access.isModerator;
  const editedPost = post.updated_at && post.updated_at > post.created_at;
  const acceptedReply = post.accepted_reply_id
    ? replies.find((r: any) => r.id === post.accepted_reply_id) ?? null
    : null;

  // Threading: top-level replies first, nested replies grouped under
  // their parent (one level max — a nested reply has no children).
  const topReplies = replies.filter((r: any) => !r.parent_reply_id);
  const nestedByParent = new Map<string, any[]>();
  for (const r of replies.filter((r: any) => r.parent_reply_id)) {
    const list = nestedByParent.get(r.parent_reply_id) ?? [];
    list.push(r);
    nestedByParent.set(r.parent_reply_id, list);
  }

  const renderReply = (reply: any, nested: boolean) => {
    const canDeleteReply = reply.author_id === access.userId || access.isModerator;
    const isAccepted = post.accepted_reply_id === reply.id;
    const isDeleted = Boolean(reply.deleted_at);
    const edited = reply.updated_at && reply.updated_at > reply.created_at;
    const parentAuthorName = nested
      ? authorNames[(replies.find((x: any) => x.id === reply.parent_reply_id)?.author_id as string) ?? ''] || 'a reply'
      : '';
    return (
      <Card
        key={reply.id}
        className={`border bg-white ${nested ? 'ml-6 sm:ml-10 border-l-4 border-l-jpblue/40' : 'border-[#D5E1ED]'} ${isAccepted ? 'border-emerald-300' : ''} ${isDeleted ? 'opacity-70 border-red-200' : ''}`}
      >
        <CardContent className="p-5 space-y-2">
          {nested && (
            <p className="text-[11px] font-bold text-jpblue">
              Reply to {parentAuthorName}
            </p>
          )}
          {isAccepted && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold w-fit">
              <CheckCircle2 className="h-3 w-3" /> Accepted answer
            </span>
          )}
          {isDeleted && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-[10px] font-bold w-fit">
              <Trash2 className="h-3 w-3" /> Removed
            </span>
          )}
          {isDeleted ? (
            <p className="text-sm text-slate-400 italic">This reply was removed.</p>
          ) : (
            <div
              className="text-sm text-jpdark leading-relaxed"
              dangerouslySetInnerHTML={{ __html: formatBody(reply.body) }}
            />
          )}
          <p className="text-[11px] text-slate-400">
            {authorNames[reply.author_id] || 'Student'} ·{' '}
            {new Date(reply.created_at).toLocaleString()}
            {edited ? ' · Edited' : ''}
          </p>
          <div className="pt-2 border-t border-[#EAF0F6] flex flex-wrap items-center gap-2">
            {!isDeleted && <ReportForm kind="reply" targetId={reply.id} courseId={course.id} />}
            {!isDeleted && !nested && !post.is_locked && course.talk_enabled && !archived && (
              <ReplyToReply
                postId={post.id}
                courseId={course.id}
                parentReplyId={reply.id}
                parentAuthorName={authorNames[reply.author_id] || 'Student'}
              />
            )}
            {!isDeleted && reply.author_id === access.userId && (
              <EditReplyToggle replyId={reply.id} postId={post.id} courseId={course.id} body={reply.body} />
            )}
            {!isDeleted && canMarkAnswered && !post.is_answered && (
              <InlineActionButton
                action={markAnswered.bind(null, post.id, course.id, reply.id)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-emerald-700 hover:text-emerald-800"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Mark as accepted answer</span>
              </InlineActionButton>
            )}
            {canDeleteReply && !isDeleted && (
              <InlineActionButton
                action={deleteReply.bind(null, reply.id, course.id)}
                requireConfirm
                confirmText="Confirm delete"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete reply</span>
              </InlineActionButton>
            )}
            {isDeleted && access.isModerator && (
              <InlineActionButton
                action={restoreReply.bind(null, reply.id, course.id)}
                className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
              >
                Restore reply
              </InlineActionButton>
            )}
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <Link
        href={`/student/community/${course.id}`}
        className="text-xs font-bold text-jpblue flex items-center gap-1 hover:underline"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to {course.title} community</span>
      </Link>

      {/* Post */}
      <Card className={`border bg-white ${post.deleted_at ? 'border-red-200 opacity-80' : 'border-[#D5E1ED]'}`}>
        <CardContent className="p-6 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-lg font-extrabold text-jpdark leading-snug">{post.title}</h1>
            <span className="flex items-center gap-1.5 shrink-0">
              {post.deleted_at && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-[10px] font-bold">
                  <Trash2 className="h-3 w-3" /> Removed
                </span>
              )}
              {post.is_answered && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                  <CheckCircle2 className="h-3 w-3" /> Answered
                </span>
              )}
              {post.is_pinned && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-jpblue text-[10px] font-bold">
                  <Pin className="h-3 w-3" /> Pinned
                </span>
              )}
              {post.is_locked && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              )}
            </span>
          </div>
          {post.deleted_at ? (
            <p className="text-sm text-slate-400 italic">This discussion was removed by its author or a moderator.</p>
          ) : (
            <div
              className="text-sm text-jpdark leading-relaxed"
              dangerouslySetInnerHTML={{ __html: formatBody(post.body) }}
            />
          )}
          <p className="text-[11px] text-slate-400">
            {authorNames[post.author_id] || 'Student'} · {new Date(post.created_at).toLocaleString()}
            {editedPost ? ' · Edited' : ''}
          </p>

          {acceptedReply && !acceptedReply.deleted_at && (
            <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/60 space-y-1">
              <p className="text-[11px] font-bold text-emerald-700 flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" /> Accepted answer
              </p>
              <div
                className="text-sm text-jpdark leading-relaxed"
                dangerouslySetInnerHTML={{ __html: formatBody(acceptedReply.body) }}
              />
              <p className="text-[11px] text-slate-400">
                {authorNames[acceptedReply.author_id] || 'Student'} ·{' '}
                {new Date(acceptedReply.created_at).toLocaleString()}
              </p>
            </div>
          )}

          <div className="pt-3 border-t border-[#EAF0F6] flex flex-wrap items-center gap-2">
            {!post.deleted_at && <ReportForm kind="post" targetId={post.id} courseId={course.id} />}
            {!post.deleted_at && isAuthor && (
              <EditPostToggle postId={post.id} courseId={course.id} title={post.title} body={post.body} />
            )}
            {!post.deleted_at && canMarkAnswered && post.is_answered && (
              <InlineActionButton
                action={markAnswered.bind(null, post.id, course.id, null)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reopen discussion</span>
              </InlineActionButton>
            )}
            {access.isModerator && (
              <>
                <InlineActionButton
                  action={pinPost.bind(null, post.id, course.id)}
                  className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
                >
                  {post.is_pinned ? 'Unpin' : 'Pin'}
                </InlineActionButton>
                <InlineActionButton
                  action={lockPost.bind(null, post.id, course.id)}
                  className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
                >
                  {post.is_locked ? 'Unlock' : 'Lock'}
                </InlineActionButton>
              </>
            )}
            {canDeletePost && !post.deleted_at && (
              <InlineActionButton
                action={deletePost.bind(null, post.id, course.id, true)}
                requireConfirm
                confirmText="Confirm delete"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete post</span>
              </InlineActionButton>
            )}
            {post.deleted_at && access.isModerator && (
              <InlineActionButton
                action={restorePost.bind(null, post.id, course.id)}
                className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
              >
                Restore post
              </InlineActionButton>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Replies */}
      <div className="space-y-3">
        <h2 className="text-base font-bold text-jpdark">
          Replies ({replyCount ?? replies.length})
        </h2>
        {replies.length === 0 ? (
          <div className="card-jp p-8 text-center border border-dashed border-[#D5E1ED]">
            <p className="text-xs text-jpmuted">No replies yet — be the first to respond.</p>
          </div>
        ) : (
          topReplies.map((reply: any) => (
            <div key={reply.id} className="space-y-3">
              {renderReply(reply, false)}
              {(nestedByParent.get(reply.id) || []).map((child: any) => renderReply(child, true))}
            </div>
          ))
        )}
        {totalReplyPages > 1 && (
          <div className="flex items-center justify-between pt-2">
            {pageNum > 1 ? (
              <Link href={`/student/community/${course.id}/${post.id}?page=${pageNum - 1}`} className="text-xs font-bold text-jpblue hover:underline">
                ← Previous page
              </Link>
            ) : (
              <span />
            )}
            <span className="text-[11px] text-jpmuted">
              Page {pageNum} of {totalReplyPages}
            </span>
            {pageNum < totalReplyPages ? (
              <Link href={`/student/community/${course.id}/${post.id}?page=${pageNum + 1}`} className="text-xs font-bold text-jpblue hover:underline">
                Next page →
              </Link>
            ) : (
              <span />
            )}
          </div>
        )}
      </div>

      {/* Reply composer */}
      {!course.talk_enabled ? (
        <div className="card-jp p-5 border border-amber-200 bg-amber-50/60 flex items-start gap-3">
          <Megaphone className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-jpdark">Discussion is off for this course — announcements only</h2>
            <p className="text-xs text-jpmuted mt-1">Replies are closed while discussion is off.</p>
          </div>
        </div>
      ) : archived ? (
        <div className="card-jp p-5 border border-slate-200 bg-slate-50 flex items-start gap-3">
          <Lock className="h-5 w-5 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-jpdark">This course is archived — discussions are read-only</h2>
            <p className="text-xs text-jpmuted mt-1">No new replies can be added.</p>
          </div>
        </div>
      ) : post.is_locked ? (
        <div className="card-jp p-5 border border-slate-200 bg-slate-50 flex items-start gap-3">
          <Lock className="h-5 w-5 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-jpdark">This discussion is locked</h2>
            <p className="text-xs text-jpmuted mt-1">A moderator locked this post — no new replies can be added.</p>
          </div>
        </div>
      ) : post.deleted_at ? null : (
        <ReplyComposer postId={post.id} courseId={course.id} />
      )}
    </div>
  );
}
