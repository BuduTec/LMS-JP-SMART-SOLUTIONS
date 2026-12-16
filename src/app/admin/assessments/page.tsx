import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Plus, CheckCircle2, BarChart3 } from 'lucide-react';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { escapeLike, isPrivilegedAdminRole, isValidUuid } from '@/lib/admin-ops-validation';

const PAGE_SIZE = 25;

interface AdminAssessmentsPageProps {
  searchParams: Promise<{
    page?: string;
    q?: string;
    courseId?: string;
    status?: string;
  }>;
}

export default async function AdminAssessmentsPage({ searchParams }: AdminAssessmentsPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const q = (params.q || '').trim();
  const courseId = isValidUuid(params.courseId) ? params.courseId!.trim() : '';
  const statusFilter = (params.status || '').trim();
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/admin/assessments');

  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();
  if (
    !callerProfile ||
    callerProfile.is_active === false ||
    !isPrivilegedAdminRole(callerProfile.role)
  ) {
    redirect('/student/dashboard');
  }

  let query = supabase
    .from('assessments')
    .select(
      `
      *,
      course:courses(id, title),
      questions(count)
    `,
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  if (q) {
    query = query.ilike('title', `%${escapeLike(q)}%`);
  }
  if (courseId) {
    query = query.eq('course_id', courseId);
  }
  if (statusFilter === 'published') {
    query = query.eq('is_published', true);
  } else if (statusFilter === 'draft') {
    query = query.eq('is_published', false);
  }

  const [{ data: dbAssessments, count }, { data: dbCourses }] = await Promise.all([
    query.range(from, from + PAGE_SIZE - 1),
    supabase.from('courses').select('id, title').order('title'),
  ]);

  const assessments: any[] = dbAssessments || [];
  const totalCount = count ?? assessments.length;
  const courses = dbCourses || [];

  const extraParams = {
    q: q || undefined,
    courseId: courseId || undefined,
    status: statusFilter || undefined,
  };
  const hasFilters = Boolean(q || courseId || statusFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
            Technical Assessments &amp; Certification Exams
          </h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Monitor graded engineering quizzes, pass thresholds, and student attempts across courses.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/progress"
            className="btn-outline text-xs py-2.5 px-4 font-bold inline-flex items-center gap-1.5 min-h-[44px]"
          >
            <BarChart3 className="h-4 w-4" />
            <span>Results &amp; Gradebook</span>
          </Link>
          <Link
            href="/instructor/assessments/new"
            className="btn-primary text-xs py-2.5 px-5 font-bold inline-flex items-center gap-1.5 min-h-[44px]"
          >
            <Plus className="h-4 w-4" />
            <span>Create Assessment</span>
          </Link>
        </div>
      </div>

      {/* Filter Bar */}
      <form
        method="GET"
        action="/admin/assessments"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end"
      >
        <div>
          <label
            htmlFor="assessments-q"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Search Assessment Title
          </label>
          <input
            id="assessments-q"
            name="q"
            defaultValue={q}
            placeholder="e.g. ETAP Short Circuit"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="assessments-courseId"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Course
          </label>
          <select
            id="assessments-courseId"
            name="courseId"
            defaultValue={courseId}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All courses</option>
            {courses.map((c: any) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="assessments-status"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Status
          </label>
          <select
            id="assessments-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="submit"
            className="flex-1 min-h-[44px] rounded-lg bg-jpblue px-4 py-2 text-xs font-bold text-white hover:opacity-95"
          >
            Apply filters
          </button>
          {hasFilters && (
            <Link
              href="/admin/assessments"
              className="min-h-[44px] inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
        </div>
      </form>

      {assessments.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {hasFilters
              ? 'No assessments match your filters'
              : pageNum > 1
                ? 'No assessments on this page'
                : 'No assessments yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {hasFilters
              ? 'Try clearing or adjusting your filter selection.'
              : pageNum > 1
                ? 'Return to an earlier page.'
                : 'Assessments appear here once an instructor creates one.'}
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {assessments.map((a: any) => (
              <div
                key={a.id}
                className="card-jp border border-slate-200 bg-white p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-bold text-sm text-jpdark flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 text-jpblue shrink-0" />
                    <span>{a.title}</span>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                      a.is_published !== false
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {a.is_published !== false ? 'Published' : 'Draft'}
                  </span>
                </div>
                <div className="text-xs text-jpmuted">
                  {a.course?.title || 'Engineering Masterclass'}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="font-bold text-emerald-700">Pass: {a.pass_mark}%</span>
                  <span className="text-jpmuted">
                    {a.time_limit_minutes ? `${a.time_limit_minutes} mins` : 'Untimed'}
                  </span>
                  <span className="text-jpmuted">
                    {a.questions?.[0]?.count ?? 0} questions
                  </span>
                </div>
                <div className="pt-2 border-t border-slate-100">
                  <Link
                    href={`/admin/progress?courseId=${a.course_id}`}
                    className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3.5 py-2 text-[11px] font-bold text-jpblue hover:bg-blue-50"
                  >
                    View Results &amp; Attempts
                  </Link>
                </div>
              </div>
            ))}
          </div>

          <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                <tr>
                  <th className="p-4 pl-5">Assessment Title</th>
                  <th className="p-4">Associated Course</th>
                  <th className="p-4">Questions</th>
                  <th className="p-4">Pass Mark</th>
                  <th className="p-4">Time Limit</th>
                  <th className="p-4">Status</th>
                  <th className="p-4 pr-5 text-right">Gradebook</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {assessments.map((a: any) => (
                  <tr key={a.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="p-4 pl-5 font-bold text-jpdark">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-jpblue shrink-0" />
                        <span>{a.title}</span>
                      </div>
                    </td>
                    <td className="p-4 text-jpmuted">{a.course?.title || 'Engineering Masterclass'}</td>
                    <td className="p-4 text-jpmuted">{a.questions?.[0]?.count ?? 0}</td>
                    <td className="p-4 font-bold text-emerald-700">{a.pass_mark}%</td>
                    <td className="p-4 text-jpmuted">
                      {a.time_limit_minutes ? `${a.time_limit_minutes} mins` : 'Untimed'}
                    </td>
                    <td className="p-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          a.is_published !== false
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {a.is_published !== false ? 'Published' : 'Draft'}
                      </span>
                    </td>
                    <td className="p-4 pr-5 text-right">
                      <Link
                        href={`/admin/progress?courseId=${a.course_id}`}
                        className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3.5 py-2 text-[11px] font-bold text-jpblue hover:bg-blue-50"
                      >
                        View Attempts
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/assessments"
        extraParams={extraParams}
      />
    </div>
  );
}
