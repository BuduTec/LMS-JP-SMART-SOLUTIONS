import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Edit } from 'lucide-react';
import { canManageAllCourses } from '@/lib/instructor-scope';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface InstructorCoursesPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function InstructorCoursesPage({ searchParams }: InstructorCoursesPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return null;

  const allCourses = await canManageAllCourses(user.id);
  let coursesQuery = supabase
    .from('courses')
    .select(
      `
      *,
      category:categories(name),
      enrolments(count)
    `,
      { count: 'exact' }
    )
;
  if (!allCourses) coursesQuery = coursesQuery.eq('instructor_id', user.id);
  const { data: courses, count } = await coursesQuery
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true })
    .range(from, from + PAGE_SIZE - 1);

  const rows = courses || [];
  const totalCount = count ?? rows.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Assigned Courses</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Curate course modules, upload ETAP calculation spreadsheets, and organize lessons.
        </p>
      </div>

      <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
        <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
            <tr>
              <th className="p-4 pl-5">Course Title</th>
              <th className="p-4">Category</th>
              <th className="p-4">Enrolled Students</th>
              <th className="p-4">Status</th>
              <th className="p-4 text-right pr-5">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-jpmuted">
                  {pageNum > 1
                    ? 'No courses on this page.'
                    : 'No courses are currently assigned to your instructor account.'}
                </td>
              </tr>
            ) : (
              rows.map((c: any) => (
                <tr key={c.id} className="hover:bg-slate-50/70 transition-colors">
                  <td data-label="Course Title" className="p-4 pl-5 font-bold text-jpdark">{c.title}</td>
                  <td data-label="Category" className="p-4 text-jpmuted">{c.category?.name || 'Power Systems'}</td>
                  <td data-label="Enrolled Students" className="p-4 font-bold text-jpdark">{c.enrolments?.[0]?.count || 0}</td>
                  <td data-label="Status" className="p-4">
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                      {c.status}
                    </span>
                  </td>
                  <td data-label="Action" className="p-4 text-right pr-5">
                    <Link
                      href={`/instructor/courses/${c.id}`}
                      className="btn-outline text-[11px] py-1.5 px-3 font-semibold inline-flex items-center gap-1"
                    >
                      <Edit className="h-3 w-3" />
                      <span>Manage</span>
                    </Link>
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
        basePath="/instructor/courses"
      />
    </div>
  );
}
