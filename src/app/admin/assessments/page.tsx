import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Plus, CheckCircle2 } from 'lucide-react';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface AdminAssessmentsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminAssessmentsPage({ searchParams }: AdminAssessmentsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const { data: dbAssessments, count } = await supabase
    .from('assessments')
    .select(
      `
      *,
      course:courses(title),
      questions(count)
    `,
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const assessments: any[] = dbAssessments || [];
  const totalCount = count ?? assessments.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
            Technical Assessments & Certification Exams
          </h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Monitor graded engineering quizzes, pass thresholds, and time limits across courses.
          </p>
        </div>
        <Link
          href="/instructor/assessments/new"
          className="btn-primary text-xs py-2.5 px-5 font-bold flex items-center gap-1.5"
        >
          <Plus className="h-4 w-4" />
          <span>Create Assessment</span>
        </Link>
      </div>

      {assessments.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {pageNum > 1 ? 'No assessments on this page' : 'No assessments yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {pageNum > 1 ? 'Return to an earlier page.' : 'Assessments appear here once an instructor creates one.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Assessment Title</th>
                <th className="p-4">Associated Course</th>
                <th className="p-4">Pass Mark</th>
                <th className="p-4">Time Limit</th>
                <th className="p-4 pr-5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {assessments.map((a: any) => (
                <tr key={a.id} className="hover:bg-slate-50/70 transition-colors">
                  <td data-label="Assessment Title" className="p-4 pl-5 font-bold text-jpdark flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-jpblue shrink-0" />
                    <span>{a.title}</span>
                  </td>
                  <td data-label="Associated Course" className="p-4 text-jpmuted">{a.course?.title || 'Engineering Masterclass'}</td>
                  <td data-label="Pass Mark" className="p-4 font-bold text-emerald-700">{a.pass_mark}%</td>
                  <td data-label="Time Limit" className="p-4 text-jpmuted">
                    {a.time_limit_minutes ? `${a.time_limit_minutes} mins` : 'Untimed'}
                  </td>
                  <td data-label="Status" className="p-4 pr-5 text-right">
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700">
                      {a.is_published !== false ? 'Published' : 'Draft'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/assessments"
      />
    </div>
  );
}
