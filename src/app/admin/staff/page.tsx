import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/server';
import { getCurrentAdmin } from '@/lib/current-admin';
import { formatDate } from '@/lib/utils';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { isPrivilegedAdminRole, sanitizePostgrestSearch } from '@/lib/admin-ops-validation';
import { resolveEmailVerified } from '@/lib/email-verification';
import {
  InviteStaffForm,
  UserAccountActions,
  CourseInstructorRowControl,
  RoleBadge,
  type StaffDirectoryUser,
  type StaffCourseRow,
} from '@/components/admin/StaffManager';
import type { UserRole } from '@/types';
import { AlertTriangle } from 'lucide-react';

const PAGE_SIZE = 25;
const COURSE_PAGE_SIZE = 20;
const INSTRUCTOR_LIST_CAP = 200;

interface AdminStaffPageProps {
  searchParams: Promise<{
    page?: string;
    coursePage?: string;
    q?: string;
    role?: string;
    status?: string;
  }>;
}

export default async function AdminStaffPage({ searchParams }: AdminStaffPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const coursePageNum = parsePageParam(params.coursePage);
  const q = (params.q || '').trim().slice(0, 120);
  const roleFilter = (params.role || '').trim();
  const statusFilter = (params.status || '').trim();

  const { user, profile: callerProfile } = await getCurrentAdmin();
  if (!user) redirect('/login?redirect=/admin/staff');
  if (
    !callerProfile ||
    callerProfile.is_active === false ||
    !isPrivilegedAdminRole(callerProfile.role)
  ) {
    redirect('/student/dashboard');
  }
  const callerRole = callerProfile.role;

  const adminSupabase = await createAdminClient();
  const from = (pageNum - 1) * PAGE_SIZE;
  const courseFrom = (coursePageNum - 1) * COURSE_PAGE_SIZE;

  let usersQuery = adminSupabase
    .from('profiles')
    .select(
      'id, email, full_name, phone, role, is_active, email_verified, created_at',
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  if (roleFilter && ['student', 'instructor', 'admin', 'super_admin'].includes(roleFilter)) {
    usersQuery = usersQuery.eq('role', roleFilter as UserRole);
  } else {
    // Default view focuses on staff accounts unless filtered or searched
    if (!q) {
      usersQuery = usersQuery.in('role', ['instructor', 'admin', 'super_admin']);
    }
  }

  if (statusFilter === 'active') {
    usersQuery = usersQuery.eq('is_active', true);
  } else if (statusFilter === 'inactive') {
    usersQuery = usersQuery.eq('is_active', false);
  }

  const safeQ = q ? sanitizePostgrestSearch(q) : '';
  if (q && !safeQ) {
    usersQuery = usersQuery.eq('id', '00000000-0000-0000-0000-000000000000');
  } else if (safeQ) {
    usersQuery = usersQuery.or(
      `full_name.ilike.%${safeQ}%,email.ilike.%${safeQ}%,phone.ilike.%${safeQ}%`
    );
  }

  const [
    { data: dbUsers, count },
    { data: dbInstructors, count: instructorTotalCount },
    { data: dbCourses, count: totalCoursesCount },
  ] = await Promise.all([
    usersQuery.range(from, from + PAGE_SIZE - 1),
    adminSupabase
      .from('profiles')
      .select('id, email, full_name, phone, role, is_active, email_verified, created_at', {
        count: 'exact',
      })
      .in('role', ['instructor', 'admin', 'super_admin'])
      .eq('is_active', true)
      .order('full_name', { ascending: true })
      .limit(INSTRUCTOR_LIST_CAP),
    adminSupabase
      .from('courses')
      .select('id, title, slug, status, instructor_id, instructor_name', { count: 'exact' })
      .order('title', { ascending: true })
      .order('id', { ascending: true })
      .range(courseFrom, courseFrom + COURSE_PAGE_SIZE - 1),
  ]);

  // profiles.email_verified is a stale copy for accounts not created via
  // the OAuth callback (incl. super_admin): derive the displayed value
  // from Supabase Auth instead of mislabelling them unverified.
  const emailVerifiedById = await resolveEmailVerified(
    adminSupabase,
    (dbUsers || []) as StaffDirectoryUser[],
    {
      knownVerifiedIds: user.email_confirmed_at
        ? new Set([user.id])
        : undefined,
    }
  );
  const users = ((dbUsers || []) as StaffDirectoryUser[]).map((u) => ({
    ...u,
    email_verified: emailVerifiedById.get(u.id) ?? Boolean(u.email_verified),
  }));
  const totalCount = count ?? users.length;
  const eligibleInstructors = (dbInstructors || []) as StaffDirectoryUser[];
  const courses = (dbCourses || []) as StaffCourseRow[];
  const totalCourseCount = totalCoursesCount ?? courses.length;
  const instructorsTruncated = (instructorTotalCount ?? eligibleInstructors.length) > INSTRUCTOR_LIST_CAP;

  const extraParams = {
    q: q || undefined,
    role: roleFilter || undefined,
    status: statusFilter || undefined,
    coursePage: coursePageNum > 1 ? String(coursePageNum) : undefined,
  };
  const courseExtraParams = {
    q: q || undefined,
    role: roleFilter || undefined,
    status: statusFilter || undefined,
    page: pageNum > 1 ? String(pageNum) : undefined,
  };
  const hasFilters = Boolean(q || roleFilter || statusFilter);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
          Staff, Roles &amp; Instructor Assignment
        </h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Invite instructors and administrators, manage role permissions, send password resets or
          verification emails, and assign course instructors.
        </p>
      </div>

      <InviteStaffForm callerRole={callerRole} />

      {/* Search / Filter Users & Staff */}
      <form
        method="GET"
        action="/admin/staff"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-start"
      >
        <div>
          <label
            htmlFor="staff-q"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Search Name, Email, or Phone
          </label>
          <input
            id="staff-q"
            name="q"
            defaultValue={q}
            placeholder="Search any account..."
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="staff-role"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Role Scope
          </label>
          <select
            id="staff-role"
            name="role"
            defaultValue={roleFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All Staff (or all matching search)</option>
            <option value="instructor">Instructors</option>
            <option value="admin">Admins</option>
            <option value="super_admin">Super Admins</option>
            <option value="student">Students (to promote or reset)</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="staff-status"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Account Status
          </label>
          <select
            id="staff-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Deactivated</option>
          </select>
        </div>

        <div>
          <div aria-hidden="true" className="hidden sm:block min-h-8 mb-1" />
          <div className="flex items-center gap-2">
          <button
            type="submit"
            className="flex-1 min-h-[44px] rounded-lg bg-jpblue px-4 py-2 text-xs font-bold text-white hover:opacity-95"
          >
            Filter
          </button>
          {hasFilters && (
            <Link
              href="/admin/staff"
              className="min-h-[44px] inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
          </div>
        </div>
      </form>

      {/* Staff & Users List */}
      {users.length === 0 ? (
        <div className="card-jp border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">No matching accounts found</p>
          <p className="text-xs text-jpmuted mt-1">
            Adjust your filters or invite a new staff member above.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile stacked cards (< md) */}
          <div className="space-y-3 md:hidden">
            {users.map((u) => (
              <div
                key={u.id}
                className="card-jp border border-slate-200 bg-white p-4 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-jpdark truncate">
                      {u.full_name || 'Unnamed Account'}
                    </div>
                    <div className="text-xs text-jpmuted truncate">{u.email}</div>
                    {u.phone && (
                      <div className="text-[11px] text-slate-500 mt-0.5">{u.phone}</div>
                    )}
                  </div>
                  <RoleBadge role={u.role} />
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-jpmuted">
                  <span
                    className={`px-2 py-0.5 rounded-full font-bold ${
                      u.is_active
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {u.is_active ? 'Active' : 'Suspended'}
                  </span>
                  <span>{u.email_verified ? 'Verified email' : 'Unverified email'}</span>
                  <span>Joined {formatDate(u.created_at)}</span>
                </div>

                <div className="pt-2 border-t border-slate-100">
                  <UserAccountActions
                    user={u}
                    callerId={user.id}
                    callerRole={callerRole}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Desktop table (>= md) */}
          <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                <tr>
                  <th className="p-4 pl-5">User</th>
                  <th className="p-4">Role</th>
                  <th className="p-4">Status</th>
                  <th className="p-4">Joined</th>
                  <th className="p-4 text-right pr-5">Role &amp; Account Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="p-4 pl-5">
                      <div className="font-bold text-jpdark">
                        {u.full_name || 'Unnamed Account'}
                      </div>
                      <div className="text-[11px] text-jpmuted">{u.email}</div>
                      {u.phone && (
                        <div className="text-[11px] text-slate-500">{u.phone}</div>
                      )}
                    </td>
                    <td className="p-4">
                      <RoleBadge role={u.role} />
                    </td>
                    <td className="p-4 space-y-1">
                      <div>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${
                            u.is_active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {u.is_active ? 'Active' : 'Suspended'}
                        </span>
                      </div>
                      <div className="text-[10px] text-jpmuted">
                        {u.email_verified ? 'Email verified' : 'Email unverified'}
                      </div>
                    </td>
                    <td className="p-4 text-jpmuted whitespace-nowrap">
                      {formatDate(u.created_at)}
                    </td>
                    <td className="p-4 pr-5">
                      <UserAccountActions
                        user={u}
                        callerId={user.id}
                        callerRole={callerRole}
                      />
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
        basePath="/admin/staff"
        extraParams={extraParams}
      />

      {/* Course Instructor Assignments */}
      <div className="space-y-4 pt-2">
        <div>
          <h2 className="text-lg font-extrabold text-jpdark">
            Course Instructor Assignments
          </h2>
          <p className="text-xs text-jpmuted mt-0.5">
            Assign an active Instructor, Admin, or Super Admin to each course so they can manage
            its curriculum, assessments, and student discussions.
          </p>
        </div>

        {instructorsTruncated && (
          <div
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900"
          >
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              More than {INSTRUCTOR_LIST_CAP} active staff accounts exist ({instructorTotalCount}{' '}
              total). Dropdown options show the first {INSTRUCTOR_LIST_CAP} alphabetically.
            </span>
          </div>
        )}

        {courses.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-8 text-center text-xs text-jpmuted">
            {coursePageNum > 1 ? 'No courses on this page.' : 'No courses created yet.'}
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {courses.map((course) => (
                <div
                  key={course.id}
                  className="card-jp border border-slate-200 bg-white p-4 space-y-3"
                >
                  <div>
                    <Link
                      href={`/admin/courses/${course.id}`}
                      className="font-bold text-sm text-jpdark hover:text-jpblue inline-flex items-center min-h-[44px]"
                    >
                      {course.title}
                    </Link>
                    <div className="text-[11px] text-jpmuted">
                      Status: <span className="uppercase font-semibold">{course.status}</span> ·
                      Current display name: {course.instructor_name || 'None'}
                    </div>
                  </div>
                  <CourseInstructorRowControl
                    course={course}
                    eligibleInstructors={eligibleInstructors}
                  />
                </div>
              ))}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th className="p-4 pl-5">Course</th>
                    <th className="p-4">Status</th>
                    <th className="p-4">Display Name</th>
                    <th className="p-4 pr-5">Assigned Instructor Account</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {courses.map((course) => (
                    <tr key={course.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-4 pl-5 font-bold text-jpdark">
                        <Link
                          href={`/admin/courses/${course.id}`}
                          className="hover:text-jpblue hover:underline inline-flex items-center min-h-[44px]"
                        >
                          {course.title}
                        </Link>
                      </td>
                      <td className="p-4 uppercase text-[10px] font-bold text-jpmuted">
                        {course.status}
                      </td>
                      <td className="p-4 text-jpmuted">
                        {course.instructor_name || '—'}
                      </td>
                      <td className="p-4 pr-5">
                        <CourseInstructorRowControl
                          course={course}
                          eligibleInstructors={eligibleInstructors}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        <Pagination
          currentPage={coursePageNum}
          totalItems={totalCourseCount}
          pageSize={COURSE_PAGE_SIZE}
          basePath="/admin/staff"
          pageParam="coursePage"
          extraParams={courseExtraParams}
        />
      </div>
    </div>
  );
}
