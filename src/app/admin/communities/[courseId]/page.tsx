import React from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import {
  deletePost,
  deleteReply,
  restorePost,
  restoreReply,
  pinPost,
  lockPost,
  removeManager,
  resolveReport,
} from '@/actions/community';
import { AddManagerForm } from '@/components/admin/AddManagerForm';
import { formatBody } from '@/lib/format';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pin, Lock, Trash2, Flag, ArrowLeft, UserMinus, CheckCircle2, RotateCcw } from 'lucide-react';

interface AdminCommunityDetailPageProps {
  params: Promise<{ courseId: string }>;
}

export default async function AdminCommunityDetailPage({ params }: AdminCommunityDetailPageProps) {
  const { courseId } = await params;
  const supabase = await createClient();

  const { data: course } = await supabase
    .from('courses')
    .select('id, title, status, talk_enabled, instructor_id')
    .eq('id', courseId)
    .single();
  if (!course) notFound();

  // Posts + replies (admin reads all, including soft-deleted rows —
  // moderators see removed content so they can restore it). Pinned
  // first, then newest.
  const { data: postsData } = await supabase
    .from('community_posts')
    .select('id, course_id, author_id, title, body, is_pinned, is_locked, is_answered, accepted_reply_id, deleted_at, created_at')
    .eq('course_id', course.id)
    .order('is_pinned', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(100);
  const posts = postsData || [];
  const postIds = posts.map((p: any) => p.id);

  let replies: any[] = [];
  if (postIds.length > 0) {
    const { data: repliesData } = await supabase
      .from('community_replies')
      .select('id, post_id, author_id, body, parent_reply_id, deleted_at, created_at')
      .in('post_id', postIds)
      .order('created_at', { ascending: true });
    replies = repliesData || [];
  }

  // Open reports for this course's content (admin reads all reports).
  const { data: reportsData } = await supabase
    .from('community_reports')
    .select('id, post_id, reply_id, reporter_id, reason, created_at')
    .order('created_at', { ascending: false })
    .limit(100);
  const allReports = reportsData || [];
  const postById = new Map<string, any>(posts.map((p: any) => [p.id, p]));
  const replyById = new Map<string, any>(replies.map((r: any) => [r.id, r]));
  const reports = allReports.filter(
    (r: any) => (r.post_id && postById.has(r.post_id)) || (r.reply_id && replyById.has(r.reply_id))
  );

  // Managers for this course.
  const { data: managersData } = await supabase
    .from('community_moderators')
    .select('id, user_id, created_at')
    .eq('course_id', course.id);
  const managers = managersData || [];

  // Names/emails for authors, reporters and managers (admin page only,
  // resolved server-side via the admin client).
  const personIds = [
    ...posts.map((p: any) => p.author_id),
    ...replies.map((r: any) => r.author_id),
    ...reports.map((r: any) => r.reporter_id),
    ...managers.map((m: any) => m.user_id),
    course.instructor_id,
  ].filter((id): id is string => Boolean(id));
  let names: Record<string, string> = {};
  if (personIds.length > 0) {
    const adminSupabase = await createAdminClient();
    const { data: profiles } = await adminSupabase
      .from('profiles')
      .select('id, full_name, email, role')
      .in('id', [...new Set(personIds)]);
    for (const p of profiles || []) {
      names[p.id] = p.full_name || p.email || 'User';
    }
  }

  const repliesByPost = new Map<string, any[]>();
  for (const r of replies) {
    const list = repliesByPost.get(r.post_id) ?? [];
    list.push(r);
    repliesByPost.set(r.post_id, list);
  }

  return (
    <div className="space-y-8 max-w-4xl mx-auto">
      <div>
        <Link href="/admin/communities" className="text-xs font-bold text-jpblue flex items-center gap-1 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Communities</span>
        </Link>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight mt-3">{course.title} — Community</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Status: {course.status} · Discussion: {course.talk_enabled ? 'On' : 'Off'} ·{' '}
          {course.instructor_id ? `Instructor: ${names[course.instructor_id] || '—'}` : 'No instructor assigned'}
        </p>
        <p className="text-xs mt-2">
          <Link href={`/admin/courses/${course.id}`} className="font-bold text-jpblue hover:underline">
            Edit course (talk toggle)
          </Link>
          {' · '}
          <Link href={`/student/community/${course.id}`} className="font-bold text-jpblue hover:underline">
            View as a student
          </Link>
        </p>
      </div>

      {/* Reports */}
      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-base font-bold text-jpdark flex items-center gap-2">
            <Flag className="h-4 w-4 text-red-600" />
            <span>Open Reports ({reports.length})</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {reports.length === 0 ? (
            <p className="text-xs text-jpmuted">No open reports for this course.</p>
          ) : (
            reports.map((report: any) => {
              const reportedPost = report.post_id ? postById.get(report.post_id) : null;
              const reportedReply = report.reply_id ? replyById.get(report.reply_id) : null;
              const target = reportedPost || reportedReply;
              return (
                <div key={report.id} className="p-4 rounded-xl border border-red-100 bg-red-50/40 space-y-2">
                  <p className="text-xs text-jpdark">
                    <span className="font-bold">Reported {reportedPost ? 'post' : 'reply'}:</span>{' '}
                    {reportedPost ? `“${reportedPost.title}”` : `“${(reportedReply?.body || '').slice(0, 120)}”`}
                  </p>
                  <p className="text-xs text-jpmuted">
                    Reason: {report.reason} · Reported by {names[report.reporter_id] || 'Student'} ·{' '}
                    {new Date(report.created_at).toLocaleString()}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {target && (
                      <Link
                        href={`/student/community/${course.id}/${reportedPost ? reportedPost.id : reportedReply.post_id}`}
                        className="text-[11px] font-bold text-jpblue hover:underline"
                      >
                        Open discussion
                      </Link>
                    )}
                    {reportedPost && (
                      <InlineActionButton
                        action={deletePost.bind(null, reportedPost.id, course.id, false)}
                        requireConfirm
                        confirmText="Confirm delete"
                        className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
                      >
                        Delete post
                      </InlineActionButton>
                    )}
                    {reportedReply && (
                      <InlineActionButton
                        action={deleteReply.bind(null, reportedReply.id, course.id)}
                        requireConfirm
                        confirmText="Confirm delete"
                        className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
                      >
                        Delete reply
                      </InlineActionButton>
                    )}
                    <InlineActionButton
                      action={resolveReport.bind(null, report.id, course.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Resolve report</span>
                    </InlineActionButton>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Managers */}
      <Card className="border border-slate-200 bg-white">
        <CardHeader>
          <CardTitle className="text-base font-bold text-jpdark">Community Managers</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <AddManagerForm courseId={course.id} />
          {managers.length === 0 ? (
            <p className="text-xs text-jpmuted">
              No extra managers yet. The super_admin, admins and the course instructor can already moderate.
            </p>
          ) : (
            <div className="space-y-2">
              {managers.map((m: any) => (
                <div key={m.id} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200">
                  <div>
                    <p className="text-xs font-bold text-jpdark">{names[m.user_id] || m.user_id}</p>
                    <p className="text-[11px] text-slate-400">
                      Added {new Date(m.created_at).toLocaleDateString()}
                    </p>
                  </div>
                  <InlineActionButton
                    action={removeManager.bind(null, course.id, m.user_id)}
                    requireConfirm
                    confirmText="Confirm remove"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
                  >
                    <UserMinus className="h-3.5 w-3.5" />
                    <span>Remove</span>
                  </InlineActionButton>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Posts */}
      <div className="space-y-3">
        <h2 className="text-base font-bold text-jpdark">Posts ({posts.length})</h2>
        {posts.length === 0 ? (
          <div className="card-jp p-10 text-center border border-dashed border-slate-200">
            <p className="text-xs text-jpmuted">No posts in this community yet.</p>
          </div>
        ) : (
          posts.map((post: any) => {
            const postReplies = repliesByPost.get(post.id) || [];
            return (
              <Card key={post.id} className={`border bg-white ${post.deleted_at ? 'border-red-200 opacity-80' : 'border-slate-200'}`}>
                <CardContent className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="font-bold text-sm text-jpdark leading-snug">{post.title}</h3>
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
                    <p className="text-xs text-slate-400 italic">This post was removed.</p>
                  ) : (
                    <div
                      className="text-xs text-jpdark leading-relaxed"
                      dangerouslySetInnerHTML={{ __html: formatBody(post.body) }}
                    />
                  )}
                  <p className="text-[11px] text-slate-400">
                    {names[post.author_id] || 'Student'} · {new Date(post.created_at).toLocaleString()} ·{' '}
                    {postReplies.length} {postReplies.length === 1 ? 'reply' : 'replies'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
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
                    {post.deleted_at ? (
                      <InlineActionButton
                        action={restorePost.bind(null, post.id, course.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Restore post</span>
                      </InlineActionButton>
                    ) : (
                      <InlineActionButton
                        action={deletePost.bind(null, post.id, course.id, false)}
                        requireConfirm
                        confirmText="Confirm remove"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold text-red-600 hover:text-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove post</span>
                      </InlineActionButton>
                    )}
                    <Link
                      href={`/student/community/${course.id}/${post.id}`}
                      className="text-[11px] font-bold text-jpblue hover:underline"
                    >
                      Open discussion
                    </Link>
                  </div>
                  {postReplies.length > 0 && (
                    <div className="space-y-2 pt-2">
                      {postReplies.map((reply: any) => (
                        <div key={reply.id} className={`p-3 rounded-xl border space-y-1 ${reply.deleted_at ? 'bg-red-50/40 border-red-100 opacity-80' : 'bg-slate-50 border-slate-100'}`}>
                          {reply.deleted_at ? (
                            <p className="text-xs text-slate-400 italic">This reply was removed.</p>
                          ) : (
                            <div
                              className="text-xs text-jpdark leading-relaxed"
                              dangerouslySetInnerHTML={{ __html: formatBody(reply.body) }}
                            />
                          )}
                          <p className="text-[11px] text-slate-400">
                            {names[reply.author_id] || 'Student'} ·{' '}
                            {new Date(reply.created_at).toLocaleString()}
                            {reply.parent_reply_id ? ' · Nested reply' : ''}
                            {post.accepted_reply_id === reply.id ? ' · Accepted answer' : ''}
                          </p>
                          {reply.deleted_at ? (
                            <InlineActionButton
                              action={restoreReply.bind(null, reply.id, course.id)}
                              className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1 px-2.5 font-bold"
                            >
                              Restore reply
                            </InlineActionButton>
                          ) : (
                            <InlineActionButton
                              action={deleteReply.bind(null, reply.id, course.id)}
                              requireConfirm
                              confirmText="Confirm remove"
                              className="inline-flex items-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1 px-2.5 font-bold text-red-600 hover:text-red-700"
                            >
                              Remove reply
                            </InlineActionButton>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
