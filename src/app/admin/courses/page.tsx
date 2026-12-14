import React from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Course } from '@/types';
import { formatCurrency } from '@/lib/utils';
import { Plus, Edit } from 'lucide-react';
import { publishCourse } from '@/actions/admin';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface AdminCoursesPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminCoursesPage({ searchParams }: AdminCoursesPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const { data: coursesData, count } = await supabase
    .from('courses')
    .select(
      `
      *,
      category:categories(name)
    `,
      { count: 'exact' }
    )
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true })
    .range(from, from + PAGE_SIZE - 1);

  const courses: Course[] = (coursesData as unknown as Course[]) || [];
  const totalCount = count ?? courses.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Course Catalogue Manager</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Create, edit, structure modules, and publish engineering masterclasses.
          </p>
        </div>
        <Link href="/admin/courses/new" className="btn-primary text-xs py-2.5 px-5 font-bold flex items-center gap-1.5">
          <Plus className="h-4 w-4" />
          <span>Create New Course</span>
        </Link>
      </div>

      {courses.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <h2 className="text-base font-bold text-jpdark">
            {pageNum > 1 ? 'No courses on this page' : 'No courses yet'}
          </h2>
          <p className="text-xs text-jpmuted mt-1 max-w-md mx-auto">
            {pageNum > 1
              ? 'Return to an earlier page.'
              : 'The catalogue is empty. Create your first course — it stays a draft until you publish it.'}
          </p>
          {pageNum === 1 && (
            <Link href="/admin/courses/new" className="btn-primary text-xs py-2.5 px-5 font-bold inline-flex items-center gap-1.5 mt-5">
              <Plus className="h-4 w-4" />
              <span>Create New Course</span>
            </Link>
          )}
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Title</th>
                <th className="p-4">Category</th>
                <th className="p-4">Status</th>
                <th className="p-4">Tuition</th>
                <th className="p-4 text-right pr-5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {courses.map((course) => {
                const isPublished = course.status === 'published';

                return (
                  <tr key={course.id} className="hover:bg-slate-50/70 transition-colors">
                    <td data-label="Title" className="p-4 pl-5 font-bold text-jpdark max-w-xs">
                      <div>{course.title}</div>
                      <span className="text-[11px] text-jpmuted font-normal">/{course.slug}</span>
                    </td>
                    <td data-label="Category" className="p-4 text-jpmuted">
                      {course.category?.name || 'Uncategorized'}
                    </td>
                    <td data-label="Status" className="p-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          isPublished
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {course.status}
                      </span>
                    </td>
                    <td data-label="Tuition" className="p-4 font-bold text-jpdark">
                      {formatCurrency(course.price, course.currency)}
                    </td>
                    <td data-label="Actions" className="p-4 text-right pr-5 space-x-2">
                      <Link
                        href={`/admin/courses/${course.id}`}
                        className="btn-outline text-[11px] py-1.5 px-3 inline-flex items-center gap-1"
                      >
                        <Edit className="h-3 w-3" />
                        <span>Edit & Curriculum</span>
                      </Link>

                      <InlineActionButton
                        action={publishCourse.bind(null, course.id, !isPublished)}
                        className={`text-[11px] font-bold px-3 py-1.5 rounded-full transition-colors ${
                          isPublished
                            ? 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                        }`}
                      >
                        {isPublished ? 'Unpublish' : 'Publish Live'}
                      </InlineActionButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/courses"
      />
    </div>
  );
}
