import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';
import { deactivateStudent } from '@/actions/admin';
import { InlineActionButton } from '@/components/ui/ActionForm';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface AdminStudentsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminStudentsPage({ searchParams }: AdminStudentsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const { data: dbStudents, count } = await supabase
    .from('profiles')
    .select(
      `
      *,
      enrolments(count)
    `,
      { count: 'exact' }
    )
    .eq('role', 'student')
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const students: any[] = dbStudents || [];
  const totalCount = count ?? students.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Student Directory</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          View all registered engineers, active enrolments, and access statuses.
        </p>
      </div>

      {students.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {pageNum > 1 ? 'No students on this page' : 'No students registered yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {pageNum > 1 ? 'Return to an earlier page.' : 'Students appear here once they sign up.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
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

                return (
                  <tr key={student.id} className="hover:bg-slate-50/70 transition-colors">
                    <td data-label="Student" className="p-4 pl-5">
                      <div className="font-bold text-jpdark">{student.full_name || 'Anonymous Student'}</div>
                      <span className="text-[11px] text-jpmuted">{student.email}</span>
                    </td>
                    <td data-label="Contact" className="p-4 text-jpmuted">
                      {student.phone || 'No phone provided'}
                    </td>
                    <td data-label="Enrolments" className="p-4 font-bold text-jpdark">
                      {enrolmentCount} {enrolmentCount === 1 ? 'course' : 'courses'}
                    </td>
                    <td data-label="Joined Date" className="p-4 text-jpmuted">{formatDate(student.created_at)}</td>
                    <td data-label="Status" className="p-4">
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
                    <td data-label="Actions" className="p-4 text-right pr-5">
                      <InlineActionButton
                        action={deactivateStudent.bind(null, student.id, !student.is_active)}
                        requireConfirm={student.is_active}
                        confirmText="Confirm deactivate"
                        className={`text-[11px] font-bold px-3 py-1.5 rounded-full transition-colors ${
                          student.is_active
                            ? 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-600'
                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                        }`}
                      >
                        {student.is_active ? 'Deactivate' : 'Reactivate'}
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
        basePath="/admin/students"
      />
    </div>
  );
}
