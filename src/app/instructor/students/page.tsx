import React from 'react';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';
import { notExpiredFilter } from '@/lib/enrolments';
import { canManageAllCourses } from '@/lib/instructor-scope';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface InstructorStudentsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function InstructorStudentsPage({ searchParams }: InstructorStudentsPageProps) {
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

  const { data: enrolments, count } =
    courseIds.length > 0
      ? await supabase
          .from('enrolments')
          .select(
            `
            *,
            student:profiles!enrolments_student_id_fkey(full_name, email, phone),
            course:courses(title)
          `,
            { count: 'exact' }
          )
          .in('course_id', courseIds)
          .eq('is_active', true)
          .or(notExpiredFilter())
          .order('enrolled_at', { ascending: false })
          .range(from, from + PAGE_SIZE - 1)
      : { data: [], count: 0 };

  const rows = enrolments || [];
  const totalCount = count ?? rows.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">My Course Students</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Directory of enrolled participants across your technical curricula.
        </p>
      </div>

      <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
        <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
            <tr>
              <th className="p-4 pl-5">Student</th>
              <th className="p-4">Contact</th>
              <th className="p-4">Enrolled Course</th>
              <th className="p-4 pr-5 text-right">Enrolled At</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="p-8 text-center text-jpmuted">
                  {pageNum > 1
                    ? 'No students on this page.'
                    : 'No enrolled students found for your assigned courses.'}
                </td>
              </tr>
            ) : (
              rows.map((e: any) => (
                <tr key={e.id} className="hover:bg-slate-50/70 transition-colors">
                  <td data-label="Student" className="p-4 pl-5">
                    <div className="font-bold text-jpdark">{e.student?.full_name || 'Student'}</div>
                    <div className="text-[11px] text-jpmuted">{e.student?.email}</div>
                  </td>
                  <td data-label="Contact" className="p-4 text-jpmuted">{e.student?.phone || '—'}</td>
                  <td data-label="Enrolled Course" className="p-4 font-semibold text-jpdark">{e.course?.title}</td>
                  <td data-label="Enrolled At" className="p-4 pr-5 text-right text-jpmuted">{formatDate(e.enrolled_at)}</td>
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
        basePath="/instructor/students"
      />
    </div>
  );
}
