import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Course } from '@/types';
import { formatCurrency } from '@/lib/utils';
import { Plus, Edit } from 'lucide-react';
import { publishCourse } from '@/actions/admin';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import {
  isPrivilegedAdminRole,
  isValidUuid,
  sanitizePostgrestSearch,
} from '@/lib/admin-ops-validation';

const PAGE_SIZE = 25;

interface AdminCoursesPageProps {
  searchParams: Promise<{
    page?: string;
    q?: string;
    categoryId?: string;
    status?: string;
  }>;
}

export default async function AdminCoursesPage({ searchParams }: AdminCoursesPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const q = (params.q || '').trim().slice(0, 120);
  const categoryId = isValidUuid(params.categoryId) ? params.categoryId!.trim() : '';
  const statusFilter = (params.status || '').trim();
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/admin/courses');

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
    .from('courses')
    .select(
      `
      *,
      category:categories(name)
    `,
      { count: 'exact' }
    )
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });

  const safeQ = q ? sanitizePostgrestSearch(q) : '';
  if (q && !safeQ) {
    query = query.eq('id', '00000000-0000-0000-0000-000000000000');
  } else if (safeQ) {
    query = query.or(`title.ilike.%${safeQ}%,slug.ilike.%${safeQ}%`);
  }
  if (categoryId) {
    query = query.eq('category_id', categoryId);
  }
  if (['draft', 'coming_soon', 'published', 'archived'].includes(statusFilter)) {
    query = query.eq('status', statusFilter);
  }

  const [{ data: coursesData, count }, { data: dbCategories }] = await Promise.all([
    query.range(from, from + PAGE_SIZE - 1),
    supabase.from('categories').select('id, name').order('sort_order'),
  ]);

  const courses: Course[] = (coursesData as unknown as Course[]) || [];
  const totalCount = count ?? courses.length;
  const categories = dbCategories || [];

  const extraParams = {
    q: q || undefined,
    categoryId: categoryId || undefined,
    status: statusFilter || undefined,
  };
  const hasFilters = Boolean(q || categoryId || statusFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Course Catalogue Manager</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Create, filter, edit, assign instructors, structure modules, and publish engineering courses.
          </p>
        </div>
        <Link
          href="/admin/courses/new"
          className="btn-primary text-xs py-2.5 px-5 font-bold flex items-center gap-1.5 min-h-[44px] self-start sm:self-auto"
        >
          <Plus className="h-4 w-4" />
          <span>Create New Course</span>
        </Link>
      </div>

      {/* Filter Bar */}
      <form
        method="GET"
        action="/admin/courses"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end"
      >
        <div>
          <label
            htmlFor="courses-q"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Search Title or Slug
          </label>
          <input
            id="courses-q"
            name="q"
            defaultValue={q}
            placeholder="e.g. ETAP or Solar"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="courses-categoryId"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Category
          </label>
          <select
            id="courses-categoryId"
            name="categoryId"
            defaultValue={categoryId}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All categories</option>
            {categories.map((cat: any) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="courses-status"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Status
          </label>
          <select
            id="courses-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="coming_soon">Coming Soon</option>
            <option value="archived">Archived</option>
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
              href="/admin/courses"
              className="min-h-[44px] inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
        </div>
      </form>

      {courses.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <h2 className="text-base font-bold text-jpdark">
            {hasFilters
              ? 'No courses match your filters'
              : pageNum > 1
                ? 'No courses on this page'
                : 'No courses yet'}
          </h2>
          <p className="text-xs text-jpmuted mt-1 max-w-md mx-auto">
            {hasFilters
              ? 'Try clearing or changing your filters.'
              : pageNum > 1
                ? 'Return to an earlier page.'
                : 'The catalogue is empty. Create your first course — it stays a draft until you publish it.'}
          </p>
          {pageNum === 1 && !hasFilters && (
            <Link href="/admin/courses/new" className="btn-primary text-xs py-2.5 px-5 font-bold inline-flex items-center gap-1.5 min-h-[44px] mt-5">
              <Plus className="h-4 w-4" />
              <span>Create New Course</span>
            </Link>
          )}
        </div>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {courses.map((course) => {
              const isPublished = course.status === 'published';
              return (
                <div
                  key={course.id}
                  className="card-jp border border-slate-200 bg-white p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-jpdark">{course.title}</div>
                      <div className="text-[11px] text-jpmuted truncate">/{course.slug}</div>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                        isPublished
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {course.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-jpmuted">
                      {course.category?.name || 'Uncategorized'}
                    </span>
                    <span className="font-bold text-jpdark">
                      {formatCurrency(course.price, course.currency)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <Link
                      href={`/admin/courses/${course.id}`}
                      className="btn-outline text-[11px] min-h-[44px] px-3.5 py-2 inline-flex items-center gap-1"
                    >
                      <Edit className="h-3.5 w-3.5" />
                      <span>Edit &amp; Curriculum</span>
                    </Link>

                    <InlineActionButton
                      action={publishCourse.bind(null, course.id, !isPublished)}
                      className={`min-h-[44px] text-[11px] font-bold px-3.5 py-2 rounded-full transition-colors ${
                        isPublished
                          ? 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          : 'bg-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {isPublished ? 'Unpublish' : 'Publish Live'}
                    </InlineActionButton>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                <tr>
                  <th className="p-4 pl-5">Title</th>
                  <th className="p-4">Category</th>
                  <th className="p-4">Instructor</th>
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
                      <td className="p-4 pl-5 font-bold text-jpdark max-w-xs">
                        <div>{course.title}</div>
                        <span className="text-[11px] text-jpmuted font-normal">/{course.slug}</span>
                      </td>
                      <td className="p-4 text-jpmuted">
                        {course.category?.name || 'Uncategorized'}
                      </td>
                      <td className="p-4 text-jpmuted">
                        {course.instructor_name || (course.instructor_id ? 'Assigned' : '—')}
                      </td>
                      <td className="p-4">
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
                      <td className="p-4 font-bold text-jpdark">
                        {formatCurrency(course.price, course.currency)}
                      </td>
                      <td className="p-4 text-right pr-5">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/admin/courses/${course.id}`}
                            className="btn-outline text-[11px] min-h-[44px] py-2 px-3.5 inline-flex items-center gap-1"
                          >
                            <Edit className="h-3.5 w-3.5" />
                            <span>Edit &amp; Curriculum</span>
                          </Link>

                          <InlineActionButton
                            action={publishCourse.bind(null, course.id, !isPublished)}
                            className={`min-h-[44px] text-[11px] font-bold px-3.5 py-2 rounded-full transition-colors ${
                              isPublished
                                ? 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                : 'bg-emerald-600 text-white hover:bg-emerald-700'
                            }`}
                          >
                            {isPublished ? 'Unpublish' : 'Publish Live'}
                          </InlineActionButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/courses"
        extraParams={extraParams}
      />
    </div>
  );
}
