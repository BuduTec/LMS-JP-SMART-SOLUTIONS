import React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCommunityAccess, getAuthorNames } from '@/lib/community';
import { ReplyComposer, ReportForm } from '@/components/community/CommunityForms';
import { deletePost, deleteReply, pinPost, lockPost } from '@/actions/community';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Pin, Lock, ArrowLeft, Trash2, Megaphone } from 'lucide-react';
import type { Metadata } from 'next';

// Communities are enrolment-gated and must never appear in search results.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface PostDetailPageProps {
  params: Promise<{ courseId: string; postId: string }>;
}

export default async function StudentCommunityPostPage({ params }: PostDetailPageProps) {
  const { courseId, postId } = await params;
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

  // Post + replies through the user-scoped client (RLS: members only).
  const { data: post } = await supabase
    .from('community_posts')
    .select('id, course_id, author_id, title, body, is_pinned, is_locked, created_at')
    .eq('id', postId)
    .eq('course_id', course.id)
    .single();
  if (!post) notFound();

  const { data: repliesData } = await supabase
    .from('community_replies')
    .select('id, post_id, author_id, body, created_at')
    .eq('post_id', post.id)
    .order('created_at', { ascending: true });
  const replies = repliesData || [];

  const authorNames = await getAuthorNames([
    post.author_id,
    ...replies.map((r: any) => r.author_id),
  ]);

  const isAuthor = post.author_id === access.userId;
  const canDeletePost = isAuthor || access.isModerator;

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
      <Card className="border border-[#D5E1ED] bg-white">
        <CardContent className="p-6 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h1 className="text-lg font-extrabold text-jpdark leading-snug">{post.title}</h1>
            <span className="flex items-center gap-1.5 shrink-0">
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
          <p className="text-sm text-jpdark leading-relaxed whitespace-pre-wrap">{post.body}</p>
          <p className="text-[11px] text-slate-400">
            {authorNames[post.author_id] || 'Student'} · {new Date(post.created_at).toLocaleString()}
          </p>

          <div className="pt-3 border-t border-[#EAF0F6] flex flex-wrap items-center gap-2">
            <ReportForm kind="post" targetId={post.id} courseId={course.id} />
            {access.isModerator && (
              <>
                <form action={pinPost.bind(null, post.id, course.id)}>
                  <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold">
                    {post.is_pinned ? 'Unpin' : 'Pin'}
                  </Button>
                </form>
                <form action={lockPost.bind(null, post.id, course.id)}>
                  <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold">
                    {post.is_locked ? 'Unlock' : 'Lock'}
                  </Button>
                </form>
              </>
            )}
            {canDeletePost && (
              <form action={deletePost.bind(null, post.id, course.id)}>
                <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700 flex items-center gap-1">
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete post</span>
                </Button>
              </form>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Replies */}
      <div className="space-y-3">
        <h2 className="text-base font-bold text-jpdark">
          Replies ({replies.length})
        </h2>
        {replies.length === 0 ? (
          <div className="card-jp p-8 text-center border border-dashed border-[#D5E1ED]">
            <p className="text-xs text-jpmuted">No replies yet — be the first to respond.</p>
          </div>
        ) : (
          replies.map((reply: any) => {
            const canDeleteReply = reply.author_id === access.userId || access.isModerator;
            return (
              <Card key={reply.id} className="border border-[#D5E1ED] bg-white">
                <CardContent className="p-5 space-y-2">
                  <p className="text-sm text-jpdark leading-relaxed whitespace-pre-wrap">{reply.body}</p>
                  <p className="text-[11px] text-slate-400">
                    {authorNames[reply.author_id] || 'Student'} ·{' '}
                    {new Date(reply.created_at).toLocaleString()}
                  </p>
                  <div className="pt-2 border-t border-[#EAF0F6] flex flex-wrap items-center gap-2">
                    <ReportForm kind="reply" targetId={reply.id} courseId={course.id} />
                    {canDeleteReply && (
                      <form action={deleteReply.bind(null, reply.id, course.id)}>
                        <Button type="submit" variant="outline" className="text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700 flex items-center gap-1">
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete reply</span>
                        </Button>
                      </form>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })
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
      ) : post.is_locked ? (
        <div className="card-jp p-5 border border-slate-200 bg-slate-50 flex items-start gap-3">
          <Lock className="h-5 w-5 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-jpdark">This discussion is locked</h2>
            <p className="text-xs text-jpmuted mt-1">A moderator locked this post — no new replies can be added.</p>
          </div>
        </div>
      ) : (
        <ReplyComposer postId={post.id} courseId={course.id} />
      )}
    </div>
  );
}
