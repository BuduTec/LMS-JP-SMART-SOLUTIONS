import React from 'react';
import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Plus } from 'lucide-react';
import { canManageAllCourses } from '@/lib/instructor-scope';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface InstructorAssessmentsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function InstructorAssessmentsPage({
  searchParams,
}: InstructorAssessmentsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect('/login');

  const allCourses = await canManageAllCourses(user.id);
  let coursesQuery = supabase.from('courses').select('id');
  if (!allCourses) coursesQuery = coursesQuery.eq('instructor_id', user.id);
  const { data: instructorCourses } = await coursesQuery;

  const courseIds = (instructorCourses || []).map((c) => c.id);

  const { data: assessments, count } =
    courseIds.length > 0
      ? await supabase
          .from('assessments')
          .select(
            `
            *,
            course:courses(title),
            questions(count)
          `,
            { count: 'exact' }
          )
          .in('course_id', courseIds)
          .order('created_at', { ascending: false })
          .range(from, from + PAGE_SIZE - 1)
      : { data: [], count: 0 };

  const rows = assessments || [];
  const totalCount = count ?? rows.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Assessment Bank</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Create and maintain quizzes and certification tests for course cohorts.
          </p>
        </div>
        <Link
          href="/instructor/assessments/new"
          className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-1.5"
        >
          <Plus className="h-4 w-4" />
          <span>New Assessment</span>
        </Link>
      </div>

      <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
        <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
            <tr>
              <th className="p-4 pl-5">Assessment Title</th>
              <th className="p-4">Associated Course</th>
              <th className="p-4">Pass Mark</th>
              <th className="p-4">Time Limit</th>
              <th className="p-4 pr-5 text-right">Questions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-jpmuted">
                  {pageNum > 1
                    ? 'No assessments on this page.'
                    : 'No assessments found for your assigned courses.'}
                </td>
              </tr>
            ) : (
              rows.map((a: any) => (
                <tr key={a.id} className="hover:bg-slate-50/70 transition-colors">
                  <td data-label="Assessment Title" className="p-4 pl-5 font-bold text-jpdark">{a.title}</td>
                  <td data-label="Associated Course" className="p-4 text-jpmuted">{a.course?.title}</td>
                  <td data-label="Pass Mark" className="p-4 font-bold text-emerald-700">{a.pass_mark}%</td>
                  <td data-label="Time Limit" className="p-4 text-jpmuted">
                    {a.time_limit_minutes ? `${a.time_limit_minutes} mins` : 'No limit'}
                  </td>
                  <td data-label="Questions" className="p-4 pr-5 text-right font-bold text-jpdark">
                    {a.questions?.[0]?.count || 0}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/instructor/assessments"
      />
    </div>
  );
}
