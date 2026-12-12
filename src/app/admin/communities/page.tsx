import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, CardContent } from '@/components/ui/card';
import { MessageSquare, Flag, ArrowRight } from 'lucide-react';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 20;

interface AdminCommunitiesPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminCommunitiesPage({ searchParams }: AdminCommunitiesPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();

  const { data: coursesData, count } = await supabase
    .from('courses')
    .select('id, title, status, talk_enabled', { count: 'exact' })
    .order('title')
    .order('id', { ascending: true })
    .range(from, from + PAGE_SIZE - 1);
  const courses = coursesData || [];
  const totalCount = count ?? courses.length;
  const courseIds = courses.map((c: any) => c.id);

  let posts: any[] = [];
  let reports: any[] = [];
  if (courseIds.length > 0) {
    const { data: postsData } = await supabase
      .from('community_posts')
      .select('id, course_id, created_at')
      .in('course_id', courseIds)
      .limit(1000);
    posts = postsData || [];

    const postIds = posts.map((p: any) => p.id);
    if (postIds.length > 0) {
      // Scope reports to this page's posts/replies — an unscoped fetch
      // capped at 1000 silently undercounts once global reports grow.
      const { data: pageReplies } = await supabase
        .from('community_replies')
        .select('id')
        .in('post_id', postIds)
        .limit(1000);
      const replyIds = (pageReplies || []).map((r: any) => r.id);
      let reportsQuery = supabase
        .from('community_reports')
        .select('id, post_id, reply_id, created_at');
      reportsQuery =
        replyIds.length > 0
          ? reportsQuery.or(
              `post_id.in.(${postIds.join(',')}),reply_id.in.(${replyIds.join(',')})`
            )
          : reportsQuery.in('post_id', postIds);
      const { data: reportsData } = await reportsQuery.limit(1000);
      reports = reportsData || [];
    }
  }

  const postCourseById = new Map<string, string>(posts.map((p: any) => [p.id, p.course_id]));
  const replyCourseById = new Map<string, string>();
  if (reports.some((r: any) => r.reply_id)) {
    const { data: repliesData } = await supabase
      .from('community_replies')
      .select('id, post_id')
      .in('post_id', posts.map((p: any) => p.id))
      .limit(1000);
    for (const r of repliesData || []) {
      const courseId = postCourseById.get(r.post_id);
      if (courseId) replyCourseById.set(r.id, courseId);
    }
  }

  const postCountByCourse = new Map<string, number>();
  for (const p of posts) {
    postCountByCourse.set(p.course_id, (postCountByCourse.get(p.course_id) ?? 0) + 1);
  }
  const reportCountByCourse = new Map<string, number>();
  for (const r of reports) {
    const courseId = r.post_id
      ? postCourseById.get(r.post_id)
      : r.reply_id
        ? replyCourseById.get(r.reply_id)
        : undefined;
    if (courseId) {
      reportCountByCourse.set(courseId, (reportCountByCourse.get(courseId) ?? 0) + 1);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Course Communities</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Every course has its own community automatically — there is nothing to create. Open a course to
          moderate its discussions, review reports and manage its managers.
        </p>
      </div>

      {courses.length === 0 ? (
        <div className="card-jp p-12 text-center space-y-3 border border-dashed border-slate-200">
          <MessageSquare className="h-10 w-10 text-jpmuted mx-auto" />
          <h3 className="text-base font-bold text-jpdark">
            {pageNum > 1 ? 'No courses on this page' : 'No courses yet'}
          </h3>
          <p className="text-xs text-jpmuted">
            {pageNum > 1 ? 'Return to an earlier page.' : 'Create a course and its community exists immediately.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {courses.map((course: any) => {
            const postCount = postCountByCourse.get(course.id) ?? 0;
            const reportCount = reportCountByCourse.get(course.id) ?? 0;
            return (
              <Link key={course.id} href={`/admin/communities/${course.id}`} className="block">
                <Card className="border border-slate-200 bg-white hover:border-jpblue/60 hover:shadow-sm transition-all">
                  <CardContent className="p-5 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <h2 className="font-bold text-sm text-jpdark truncate">{course.title}</h2>
                      <p className="text-[11px] text-slate-400 mt-1">
                        Status: {course.status} · Discussion:{' '}
                        <span className={course.talk_enabled ? 'text-emerald-700 font-bold' : 'font-bold'}>
                          {course.talk_enabled ? 'On' : 'Off'}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-4 shrink-0">
                      <span className="text-center">
                        <span className="block text-base font-extrabold text-jpdark">{postCount}</span>
                        <span className="block text-[10px] font-bold uppercase text-slate-400">Posts</span>
                      </span>
                      <span className="text-center">
                        <span
                          className={`inline-flex items-center gap-1 text-base font-extrabold ${
                            reportCount > 0 ? 'text-red-600' : 'text-jpdark'
                          }`}
                        >
                          <Flag className="h-3.5 w-3.5" />
                          {reportCount}
                        </span>
                        <span className="block text-[10px] font-bold uppercase text-slate-400">Reports</span>
                      </span>
                      <ArrowRight className="h-4 w-4 text-jpmuted" />
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/communities"
      />
    </div>
  );
}
