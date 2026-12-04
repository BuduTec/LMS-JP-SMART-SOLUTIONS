import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getCommunityAccess, getAuthorNames } from '@/lib/community';
import { PostComposer } from '@/components/community/CommunityForms';
import { Card, CardContent } from '@/components/ui/card';
import { MessageSquare, Pin, Lock, Megaphone, ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';

// Communities are enrolment-gated and must never appear in search results.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface CommunityPageProps {
  params: Promise<{ courseId: string }>;
}

export default async function StudentCommunityPage({ params }: CommunityPageProps) {
  const { courseId } = await params;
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

  // Posts are read through the user-scoped client: RLS only returns
  // rows for members of this course (pinned first, then newest).
  const { data: postsData } = await supabase
    .from('community_posts')
    .select('id, course_id, author_id, title, body, is_pinned, is_locked, created_at')
    .eq('course_id', course.id)
    .order('is_pinned', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(50);
  const posts = postsData || [];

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
      ) : (
        <PostComposer courseId={course.id} />
      )}

      {posts.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-[#D5E1ED]">
          <MessageSquare className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">No discussions yet</h3>
          <p className="text-xs text-jpmuted max-w-sm mx-auto leading-relaxed">
            {talkOn
              ? 'Be the first to start a discussion — ask a question or share something useful with the class.'
              : 'When discussion opens, posts from your classmates will appear here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {posts.map((post: any) => (
            <Link
              key={post.id}
              href={`/student/community/${course.id}/${post.id}`}
              className="block"
            >
              <Card className="border border-[#D5E1ED] bg-white hover:border-jpblue/60 hover:shadow-sm transition-all">
                <CardContent className="p-5 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="font-bold text-sm text-jpdark leading-snug">{post.title}</h2>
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
                  <p className="text-xs text-jpmuted leading-relaxed line-clamp-2">{post.body}</p>
                  <p className="text-[11px] text-slate-400">
                    {authorNames[post.author_id] || 'Student'} ·{' '}
                    {new Date(post.created_at).toLocaleString()} ·{' '}
                    {replyCounts[post.id] ?? 0} {(replyCounts[post.id] ?? 0) === 1 ? 'reply' : 'replies'}
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
