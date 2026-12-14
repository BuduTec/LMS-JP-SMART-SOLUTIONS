import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';
import { ManualEnrolmentForm } from '@/components/admin/ManualEnrolmentForm';
import { RevokeEnrolmentForm } from '@/components/admin/RevokeEnrolmentForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface AdminEnrolmentsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminEnrolmentsPage({ searchParams }: AdminEnrolmentsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();

  // The `!enrolments_student_id_fkey` pin is required: enrolments has
  // TWO foreign keys to profiles (student_id and enrolled_by), so a bare
  // `student:profiles(...)` embed fails with PostgREST PGRST201 and the
  // page silently renders the empty state. Do not remove the pin.
  const [{ data: dbEnrolments, count }, { data: dbStudents }, { data: dbCourses }] =
    await Promise.all([
      supabase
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
        .range(from, from + PAGE_SIZE - 1),
      supabase.from('profiles').select('id, full_name, email').eq('role', 'student'),
      supabase.from('courses').select('id, title, status').order('title'),
    ]);

  const enrolments: any[] = dbEnrolments || [];
  const totalCount = count ?? enrolments.length;
  const students: any[] = dbStudents || [];
  const courses: any[] = dbCourses || [];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Enrolment Management</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          View active course seat licences and manually assign students to technical masterclasses.
        </p>
      </div>

      <ManualEnrolmentForm students={students} courses={courses} />

      {/* Enrolments Table */}
      {enrolments.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {pageNum > 1 ? 'No enrolments on this page' : 'No enrolments yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {pageNum > 1 ? 'Return to an earlier page.' : 'Enrolments appear here once a student pays or is granted access.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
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
                    <td data-label="Student" className="p-4 pl-5">
                      <div className="font-bold text-jpdark">{e.student?.full_name || 'Student'}</div>
                      <div className="text-[11px] text-jpmuted">{e.student?.email}</div>
                    </td>
                    <td data-label="Enrolled Course" className="p-4 font-semibold text-jpdark">{e.course?.title}</td>
                    <td data-label="Enrolled Date" className="p-4 text-jpmuted">{formatDate(e.enrolled_at)}</td>
                    <td data-label="Notes" className="p-4 text-jpmuted italic">{e.notes || 'Online checkout'}</td>
                    <td data-label="Status" className="p-4 text-right pr-5">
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
                    <td data-label="Actions" className="p-4 text-right pr-5">
                      {status === 'Active' && <RevokeEnrolmentForm enrolmentId={e.id} />}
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
        basePath="/admin/enrolments"
      />
    </div>
  );
}
