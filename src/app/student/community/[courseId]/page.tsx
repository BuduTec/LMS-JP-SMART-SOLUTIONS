import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCommunityAccess, getAuthorNames } from '@/lib/community';
import { PostComposer } from '@/components/community/CommunityForms';
import { Card, CardContent } from '@/components/ui/card';
import { MessageSquare, Pin, Lock, Megaphone, ArrowRight, CheckCircle2, Trash2 } from 'lucide-react';
import { restorePost } from '@/actions/community';
import { InlineActionButton } from '@/components/ui/ActionForm';
import type { Metadata } from 'next';

// Communities are enrolment-gated and must never appear in search results.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 20;

interface CommunityPageProps {
  params: Promise<{ courseId: string }>;
  searchParams: Promise<{ q?: string; filter?: string; page?: string }>;
}

export default async function StudentCommunityPage({ params, searchParams }: CommunityPageProps) {
  const { courseId } = await params;
  const { q, filter, page } = await searchParams;
  const search = (q || '').trim();
  const answeredFilter = filter === 'answered' || filter === 'unanswered' ? filter : 'all';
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
        <MessageSquare className="h-10 w-10 text-jpmuted mx-auto" />
        <h1 className="text-xl font-extrabold text-jpdark">Communities are currently disabled</h1>
        <p className="text-xs text-jpmuted">Course communities have been turned off by the administrator.</p>
        <Link href="/student/dashboard" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex">
          Back to Dashboard
        </Link>
      </div>
    );
  }

  // Non-members see this state and NOTHING else: no course title, no
  // post titles, no bodies, no member list.
  if (!access.isMember || !access.course) {
    return (
      <div className="max-w-2xl mx-auto py-16 text-center space-y-3">
        <Lock className="h-10 w-10 text-jpmuted mx-auto" />
        <h1 className="text-xl font-extrabold text-jpdark">You’re not enrolled in this course</h1>
        <p className="text-xs text-jpmuted leading-relaxed">
          This community is private to students enrolled in the course. Enrol first, then join the discussion.
        </p>
        <Link href="/courses" className="btn-primary text-xs py-2.5 px-6 font-bold inline-flex">
          Browse Courses
        </Link>
      </div>
    );
  }

  const course = access.course;
  const talkOn = course.talk_enabled;
  const archived = course.status === 'archived';

  // Posts are read through the user-scoped client: RLS only returns
  // rows for members of this course (pinned first, then newest).
  // Search is ILIKE on title/body, scoped to this course — results can
  // never leak another course's content. Moderators also see
  // soft-deleted posts (RLS), shown with a Restore button.
  let query = supabase
    .from('community_posts')
    .select(
      'id, course_id, author_id, title, body, is_pinned, is_locked, is_answered, accepted_reply_id, deleted_at, created_at, updated_at',
      { count: 'exact' }
    )
    .eq('course_id', course.id);
  if (search) {
    // PostgREST .or() splits on commas, so strip them from the term.
    const escaped = search.replace(/,/g, ' ').replace(/[%_\\]/g, (c) => `\\${c}`);
    query = query.or(`title.ilike.%${escaped}%,body.ilike.%${escaped}%`);
  }
  if (answeredFilter === 'answered') query = query.eq('is_answered', true);
  if (answeredFilter === 'unanswered') query = query.eq('is_answered', false);
  const from = (pageNum - 1) * PAGE_SIZE;
  const { data: postsData, count } = await query
    .order('is_pinned', { ascending: false })
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);
  const posts = postsData || [];
  const totalPages = Math.max(1, Math.ceil((count ?? 0) / PAGE_SIZE));

  const authorNames = await getAuthorNames(posts.map((p: any) => p.author_id));

  // Reply counts (read through the same member-scoped client).
  let replyCounts: Record<string, number> = {};
  if (posts.length > 0) {
    const { data: repliesData } = await supabase
      .from('community_replies')
      .select('post_id')
      .in(
        'post_id',
        posts.map((p: any) => p.id)
      );
    for (const r of repliesData || []) {
      replyCounts[r.post_id] = (replyCounts[r.post_id] ?? 0) + 1;
    }
  }

  const listHref = (overrides: { q?: string; filter?: string; page?: number }) => {
    const params = new URLSearchParams();
    const nextQ = overrides.q ?? search;
    const nextFilter = overrides.filter ?? answeredFilter;
    const nextPage = overrides.page ?? pageNum;
    if (nextQ) params.set('q', nextQ);
    if (nextFilter !== 'all') params.set('filter', nextFilter);
    if (nextPage > 1) params.set('page', String(nextPage));
    const qs = params.toString();
    return `/student/community/${course.id}${qs ? `?${qs}` : ''}`;
  };

  return (
    <div className="space-y-6 max-w-3xl mx-auto">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-jpblue">Course Community</p>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight mt-1">{course.title}</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-1">
          Ask questions, share answers and discuss the course with your classmates and instructor.
        </p>
      </div>

      {!talkOn ? (
        <div className="card-jp p-5 border border-amber-200 bg-amber-50/60 flex items-start gap-3">
          <Megaphone className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-jpdark">Discussion is off for this course — announcements only</h2>
            <p className="text-xs text-jpmuted mt-1 leading-relaxed">
              The instructor has not opened student discussion for this course yet. Course news still
              arrives as announcements.
            </p>
            <Link href="/student/announcements" className="text-xs font-bold text-jpblue hover:underline mt-2 inline-flex items-center gap-1">
              <span>View announcements</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      ) : archived ? (
        <div className="card-jp p-5 border border-slate-200 bg-slate-50 flex items-start gap-3">
          <Lock className="h-5 w-5 text-slate-500 shrink-0 mt-0.5" />
          <div>
            <h2 className="text-sm font-bold text-jpdark">This course is archived — discussions are read-only</h2>
            <p className="text-xs text-jpmuted mt-1 leading-relaxed">
              The discussion history is still available to read, but no new posts or replies can be added.
            </p>
          </div>
        </div>
      ) : (
        <PostComposer courseId={course.id} />
      )}

      {/* Search + answered filter */}
      <form action={`/student/community/${course.id}`} method="get" className="flex flex-col sm:flex-row gap-2">
        <input
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search discussions in this course…"
          className="flex-1 h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
        />
        <select
          name="filter"
          defaultValue={answeredFilter}
          className="h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
        >
          <option value="all">All discussions</option>
          <option value="unanswered">Unanswered</option>
          <option value="answered">Answered</option>
        </select>
        <button type="submit" className="btn-primary text-xs py-2.5 px-5 font-bold">
          Search
        </button>
      </form>

      {posts.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
          <MessageSquare className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">
            {search || answeredFilter !== 'all' ? 'No matching discussions' : 'No discussions yet'}
          </h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto leading-relaxed">
            {search || answeredFilter !== 'all'
              ? 'Try a different search or filter.'
              : talkOn
                ? 'Be the first to start a discussion — ask a question or share something useful with the class.'
                : 'When discussion opens, posts from your classmates will appear here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {posts.map((post: any) => {
            const deleted = Boolean(post.deleted_at);
            const card = (
              <Card className={`border bg-white hover:border-jpblue/60 hover:shadow-sm transition-all ${deleted ? 'border-red-200 opacity-70' : 'border-[#D5E1ED]'}`}>
                <CardContent className="p-5 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="font-bold text-sm text-jpdark leading-snug">{post.title}</h2>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {deleted && (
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
                  <p className="text-xs text-jpmuted leading-relaxed line-clamp-2">{post.body}</p>
                  <p className="text-[11px] text-slate-400">
                    {authorNames[post.author_id] || 'Student'} ·{' '}
                    {new Date(post.created_at).toLocaleString()} ·{' '}
                    {replyCounts[post.id] ?? 0} {(replyCounts[post.id] ?? 0) === 1 ? 'reply' : 'replies'}
                    {post.updated_at && post.updated_at > post.created_at ? ' · Edited' : ''}
                  </p>
                  {deleted && access.isModerator && (
                    <InlineActionButton
                      action={restorePost.bind(null, post.id, course.id)}
                      className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] py-1.5 px-3 font-bold"
                    >
                      Restore post
                    </InlineActionButton>
                  )}
                </CardContent>
              </Card>
            );
            // Removed posts are not linked (they no longer render a
            // detail page for non-moderators); moderators restore
            // from the list.
            return deleted ? (
              <div key={post.id}>{card}</div>
            ) : (
              <Link key={post.id} href={`/student/community/${course.id}/${post.id}`} className="block">
                {card}
              </Link>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between pt-2">
          {pageNum > 1 ? (
            <Link href={listHref({ page: pageNum - 1 })} className="text-xs font-bold text-jpblue hover:underline">
              ← Previous page
            </Link>
          ) : (
            <span />
          )}
          <span className="text-[11px] text-jpmuted">
            Page {pageNum} of {totalPages}
          </span>
          {pageNum < totalPages ? (
            <Link href={listHref({ page: pageNum + 1 })} className="text-xs font-bold text-jpblue hover:underline">
              Next page →
            </Link>
          ) : (
            <span />
          )}
        </div>
      )}
    </div>
  );
}
