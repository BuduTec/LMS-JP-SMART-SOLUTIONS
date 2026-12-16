import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';
import { toggleUserActiveAction } from '@/actions/admin-ops';
import { isPrivilegedAdminRole, sanitizePostgrestSearch } from '@/lib/admin-ops-validation';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { Download, Eye } from 'lucide-react';

const PAGE_SIZE = 25;

interface AdminStudentsPageProps {
  searchParams: Promise<{
    page?: string;
    q?: string;
    status?: string;
  }>;
}

export default async function AdminStudentsPage({ searchParams }: AdminStudentsPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const q = (params.q || '').trim().slice(0, 120);
  const statusFilter = (params.status || '').trim();
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/admin/students');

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
    .from('profiles')
    .select(
      `
      *,
      enrolments!enrolments_student_id_fkey(count)
    `,
      { count: 'exact' }
    )
    .eq('role', 'student')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  if (statusFilter === 'active') {
    query = query.eq('is_active', true);
  } else if (statusFilter === 'suspended') {
    query = query.eq('is_active', false);
  }

  const safeQ = q ? sanitizePostgrestSearch(q) : '';
  if (q && !safeQ) {
    query = query.eq('id', '00000000-0000-0000-0000-000000000000');
  } else if (safeQ) {
    query = query.or(
      `full_name.ilike.%${safeQ}%,email.ilike.%${safeQ}%,phone.ilike.%${safeQ}%`
    );
  }

  const { data: dbStudents, count } = await query.range(from, from + PAGE_SIZE - 1);

  const students: any[] = dbStudents || [];
  const totalCount = count ?? students.length;

  const exportParams = new URLSearchParams({ type: 'students' });
  if (q) exportParams.set('q', q);
  if (statusFilter === 'active' || statusFilter === 'suspended') exportParams.set('status', statusFilter);

  const extraParams = {
    q: q || undefined,
    status: statusFilter || undefined,
  };
  const hasFilters = Boolean(q || statusFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Student Directory</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Search students, inspect progress and payments, update profiles, or export roster CSVs.
          </p>
        </div>
        <a
          href={`/api/admin/export?${exportParams.toString()}`}
          className="btn-outline text-xs py-2.5 px-4 font-bold inline-flex items-center gap-1.5 min-h-[44px] self-start sm:self-auto"
        >
          <Download className="h-4 w-4" />
          <span>Export Students CSV</span>
        </a>
      </div>

      {/* Filter Bar */}
      <form
        method="GET"
        action="/admin/students"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
      >
        <div>
          <label
            htmlFor="students-q"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Search Name, Email, or Phone
          </label>
          <input
            id="students-q"
            name="q"
            defaultValue={q}
            placeholder="e.g. Chinedu or @gmail.com"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="students-status"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Account Status
          </label>
          <select
            id="students-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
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
              href="/admin/students"
              className="min-h-[44px] inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
        </div>
      </form>

      {students.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {hasFilters
              ? 'No students match your filters'
              : pageNum > 1
                ? 'No students on this page'
                : 'No students registered yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {hasFilters
              ? 'Try clearing or broadening your search.'
              : pageNum > 1
                ? 'Return to an earlier page.'
                : 'Students appear here once they sign up.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile stacked cards (< md) */}
          <div className="space-y-3 md:hidden">
            {students.map((student: any) => {
              const enrolmentCount =
                student.enrolments?.[0]?.count ?? student.enrolment_count ?? 0;
              const isSelf = student.id === user.id;

              return (
                <div
                  key={student.id}
                  className="card-jp border border-slate-200 bg-white p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        href={`/admin/students/${student.id}`}
                        className="font-bold text-sm text-jpdark hover:text-jpblue inline-flex items-center min-h-[44px] truncate max-w-full"
                      >
                        <span className="truncate">{student.full_name || 'Anonymous Student'}</span>
                      </Link>
                      <div className="text-xs text-jpmuted truncate">{student.email}</div>
                      {student.phone && (
                        <div className="text-[11px] text-slate-500 mt-0.5">{student.phone}</div>
                      )}
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                        student.is_active
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {student.is_active ? 'Active' : 'Suspended'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-xs text-jpmuted">
                    <span className="font-semibold text-jpdark">
                      {enrolmentCount} {enrolmentCount === 1 ? 'course' : 'courses'}
                    </span>
                    <span>Joined {formatDate(student.created_at)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <Link
                      href={`/admin/students/${student.id}`}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-bold text-jpblue hover:bg-blue-50"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Inspect &amp; Edit</span>
                    </Link>

                    {!isSelf && (
                      <InlineActionButton
                        action={toggleUserActiveAction.bind(null, student.id, !student.is_active)}
                        requireConfirm={student.is_active}
                        confirmText="Confirm deactivate"
                        className={`min-h-[44px] text-[11px] font-bold px-3.5 py-2 rounded-lg transition-colors ${
                          student.is_active
                            ? 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-600'
                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                        }`}
                      >
                        {student.is_active ? 'Deactivate' : 'Reactivate'}
                      </InlineActionButton>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop table (>= md) */}
          <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                <tr>
                  <th className="p-4 pl-5">Student</th>
                  <th className="p-4">Contact</th>
                  <th className="p-4">Enrolments</th>
                  <th className="p-4">Joined Date</th>
                  <th className="p-4">Status</th>
                  <th className="p-4 text-right pr-5">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {students.map((student: any) => {
                  const enrolmentCount =
                    student.enrolments?.[0]?.count ?? student.enrolment_count ?? 0;
                  const isSelf = student.id === user.id;

                  return (
                    <tr key={student.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-4 pl-5">
                        <Link
                          href={`/admin/students/${student.id}`}
                          className="font-bold text-jpdark hover:text-jpblue hover:underline inline-flex items-center min-h-[44px]"
                        >
                          {student.full_name || 'Anonymous Student'}
                        </Link>
                        <div className="text-[11px] text-jpmuted">{student.email}</div>
                      </td>
                      <td className="p-4 text-jpmuted">
                        {student.phone || 'No phone provided'}
                      </td>
                      <td className="p-4 font-bold text-jpdark">
                        {enrolmentCount} {enrolmentCount === 1 ? 'course' : 'courses'}
                      </td>
                      <td className="p-4 text-jpmuted">{formatDate(student.created_at)}</td>
                      <td className="p-4">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            student.is_active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {student.is_active ? 'Active' : 'Suspended'}
                        </span>
                      </td>
                      <td className="p-4 text-right pr-5">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/admin/students/${student.id}`}
                            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-slate-200 px-3.5 py-2 text-[11px] font-bold text-jpblue hover:bg-blue-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Details</span>
                          </Link>
                          {!isSelf && (
                            <InlineActionButton
                              action={toggleUserActiveAction.bind(null, student.id, !student.is_active)}
                              requireConfirm={student.is_active}
                              confirmText="Confirm deactivate"
                              className={`min-h-[44px] text-[11px] font-bold px-3.5 py-2 rounded-full transition-colors ${
                                student.is_active
                                  ? 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-600'
                                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
                              }`}
                            >
                              {student.is_active ? 'Deactivate' : 'Reactivate'}
                            </InlineActionButton>
                          )}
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
        basePath="/admin/students"
        extraParams={extraParams}
      />
    </div>
  );
}
