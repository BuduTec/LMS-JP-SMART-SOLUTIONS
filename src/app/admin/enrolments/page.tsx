import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';
import { ManualEnrolmentForm } from '@/components/admin/ManualEnrolmentForm';
import { RevokeEnrolmentForm } from '@/components/admin/RevokeEnrolmentForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import {
  isPrivilegedAdminRole,
  isValidUuid,
  sanitizePostgrestSearch,
} from '@/lib/admin-ops-validation';
import { AlertTriangle, Download } from 'lucide-react';

const PAGE_SIZE = 25;
const INITIAL_STUDENT_LIMIT = 100;
const MATCHED_STUDENT_CAP = 200;

interface AdminEnrolmentsPageProps {
  searchParams: Promise<{
    page?: string;
    q?: string;
    courseId?: string;
    status?: string;
  }>;
}

export default async function AdminEnrolmentsPage({ searchParams }: AdminEnrolmentsPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const q = (params.q || '').trim().slice(0, 120);
  const courseId = isValidUuid(params.courseId) ? params.courseId!.trim() : '';
  const statusFilter = (params.status || '').trim();
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/admin/enrolments');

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

  const [{ data: dbStudents, count: totalStudentCount }, { data: dbCourses }] =
    await Promise.all([
      supabase
        .from('profiles')
        .select('id, full_name, email', { count: 'exact' })
        .eq('role', 'student')
        .order('full_name', { ascending: true })
        .limit(INITIAL_STUDENT_LIMIT),
      supabase.from('courses').select('id, title, status').order('title'),
    ]);

  const safeQ = q ? sanitizePostgrestSearch(q) : '';
  let matchedStudentIds: string[] | null = null;
  let matchedStudentTotalCount = 0;
  let forceEmpty = false;

  if (safeQ) {
    const { data: matchedProfiles, count: matchedProfilesCount } = await supabase
      .from('profiles')
      .select('id', { count: 'exact' })
      .or(`full_name.ilike.%${safeQ}%,email.ilike.%${safeQ}%`)
      .order('id', { ascending: true })
      .limit(MATCHED_STUDENT_CAP);
    matchedStudentIds = (matchedProfiles || []).map((p) => p.id);
    matchedStudentTotalCount = matchedProfilesCount ?? matchedStudentIds.length;
    if (matchedStudentIds.length === 0) {
      forceEmpty = true;
    }
  } else if (q) {
    forceEmpty = true;
  }

  let enrolments: any[] = [];
  let totalCount = 0;

  if (!forceEmpty) {
    // The `!enrolments_student_id_fkey` pin is required: enrolments has
    // TWO foreign keys to profiles (student_id and enrolled_by).
    let query = supabase
      .from('enrolments')
      .select(
        `
        *,
        student:profiles!enrolments_student_id_fkey(id, full_name, email),
        course:courses(id, title)
      `,
        { count: 'exact' }
      )
      .order('enrolled_at', { ascending: false })
      .order('id', { ascending: false });

    if (courseId) {
      query = query.eq('course_id', courseId);
    }
    if (matchedStudentIds) {
      query = query.in('student_id', matchedStudentIds);
    }
    const nowIso = new Date().toISOString();
    if (statusFilter === 'active') {
      query = query.eq('is_active', true).or(`expires_at.is.null,expires_at.gt.${nowIso}`);
    } else if (statusFilter === 'revoked') {
      query = query.eq('is_active', false);
    } else if (statusFilter === 'expired') {
      query = query.eq('is_active', true).lte('expires_at', nowIso);
    }

    const { data: dbEnrolments, count } = await query.range(from, from + PAGE_SIZE - 1);
    enrolments = dbEnrolments || [];
    totalCount = count ?? enrolments.length;
  }

  const students: any[] = dbStudents || [];
  const courses: any[] = dbCourses || [];
  const studentMatchTruncated = matchedStudentTotalCount > MATCHED_STUDENT_CAP;

  const exportParams = new URLSearchParams({ type: 'enrolments' });
  if (q) exportParams.set('q', q);
  if (courseId) exportParams.set('courseId', courseId);
  if (statusFilter === 'active' || statusFilter === 'revoked' || statusFilter === 'expired') {
    exportParams.set('status', statusFilter);
  }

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
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Enrolment Management</h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            View active course seat licences, filter enrolments, and manually assign students.
          </p>
        </div>
        <a
          href={`/api/admin/export?${exportParams.toString()}`}
          className="btn-outline text-xs py-2.5 px-4 font-bold inline-flex items-center gap-1.5 min-h-[44px] self-start sm:self-auto"
        >
          <Download className="h-4 w-4" />
          <span>Export Enrolments CSV</span>
        </a>
      </div>

      <ManualEnrolmentForm
        students={students}
        courses={courses}
        totalStudentCount={totalStudentCount ?? students.length}
      />

      {/* Filter Bar */}
      <form
        method="GET"
        action="/admin/enrolments"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end"
      >
        <div>
          <label
            htmlFor="enrolments-q"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Search Student Name or Email
          </label>
          <input
            id="enrolments-q"
            name="q"
            defaultValue={q}
            placeholder="Student name or email..."
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="enrolments-courseId"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Course
          </label>
          <select
            id="enrolments-courseId"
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
            htmlFor="enrolments-status"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Status
          </label>
          <select
            id="enrolments-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="expired">Expired</option>
            <option value="revoked">Revoked</option>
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
              href="/admin/enrolments"
              className="min-h-[44px] inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
        </div>
      </form>

      {studentMatchTruncated && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900"
        >
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Search matched {matchedStudentTotalCount} students; displaying enrolments for the first{' '}
            {MATCHED_STUDENT_CAP} matches. Narrow your query for exact results.
          </span>
        </div>
      )}

      {/* Enrolments List */}
      {enrolments.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {hasFilters
              ? 'No enrolments match your filters'
              : pageNum > 1
                ? 'No enrolments on this page'
                : 'No enrolments yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {hasFilters
              ? 'Try clearing or broadening your filter options.'
              : pageNum > 1
                ? 'Return to an earlier page.'
                : 'Enrolments appear here once a student pays or is granted access.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile stacked cards (< md) */}
          <div className="space-y-3 md:hidden">
            {enrolments.map((e: any) => {
              const isExpired =
                e.expires_at && new Date(e.expires_at).getTime() <= Date.now();
              const status = !e.is_active
                ? 'Revoked'
                : isExpired
                  ? 'Expired'
                  : 'Active';
              return (
                <div
                  key={e.id}
                  className="card-jp border border-slate-200 bg-white p-4 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      {e.student?.id ? (
                        <Link
                          href={`/admin/students/${e.student.id}`}
                          className="font-bold text-sm text-jpdark hover:text-jpblue truncate inline-flex items-center min-h-[44px]"
                        >
                          {e.student?.full_name || 'Student'}
                        </Link>
                      ) : (
                        <div className="font-bold text-sm text-jpdark">Student</div>
                      )}
                      <div className="text-xs text-jpmuted truncate">{e.student?.email}</div>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                        status === 'Active'
                          ? 'bg-emerald-50 text-emerald-700'
                          : status === 'Expired'
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {status}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-jpdark">{e.course?.title}</div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-jpmuted">
                    <span>Enrolled {formatDate(e.enrolled_at)}</span>
                    <span className="italic">{e.notes || 'Online checkout'}</span>
                  </div>
                  {status === 'Active' && (
                    <div className="pt-2 border-t border-slate-100">
                      <RevokeEnrolmentForm enrolmentId={e.id} />
                    </div>
                  )}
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
                  <th className="p-4">Enrolled Course</th>
                  <th className="p-4">Enrolled Date</th>
                  <th className="p-4">Notes</th>
                  <th className="p-4 text-right pr-5">Status</th>
                  <th className="p-4 text-right pr-5">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {enrolments.map((e: any) => {
                  const isExpired =
                    e.expires_at && new Date(e.expires_at).getTime() <= Date.now();
                  const status = !e.is_active
                    ? 'Revoked'
                    : isExpired
                      ? 'Expired'
                      : 'Active';
                  return (
                    <tr key={e.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-4 pl-5">
                        {e.student?.id ? (
                          <Link
                            href={`/admin/students/${e.student.id}`}
                            className="font-bold text-jpdark hover:text-jpblue hover:underline"
                          >
                            {e.student?.full_name || 'Student'}
                          </Link>
                        ) : (
                          <div className="font-bold text-jpdark">Student</div>
                        )}
                        <div className="text-[11px] text-jpmuted">{e.student?.email}</div>
                      </td>
                      <td className="p-4 font-semibold text-jpdark">{e.course?.title}</td>
                      <td className="p-4 text-jpmuted whitespace-nowrap">{formatDate(e.enrolled_at)}</td>
                      <td className="p-4 text-jpmuted italic">{e.notes || 'Online checkout'}</td>
                      <td className="p-4 text-right pr-5">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            status === 'Active'
                              ? 'bg-emerald-50 text-emerald-700'
                              : status === 'Expired'
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {status}
                        </span>
                      </td>
                      <td className="p-4 text-right pr-5">
                        {status === 'Active' && <RevokeEnrolmentForm enrolmentId={e.id} />}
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
        basePath="/admin/enrolments"
        extraParams={extraParams}
      />
    </div>
  );
}
