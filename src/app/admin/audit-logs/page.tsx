import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface AdminAuditLogsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminAuditLogsPage({ searchParams }: AdminAuditLogsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const { data: dbLogs, count } = await supabase
    .from('audit_logs')
    .select(
      `
      *,
      user:profiles(full_name, email)
    `,
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const logs: any[] = dbLogs || [];
  const totalCount = count ?? logs.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Security & Audit Logs</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Immutable event stream of administrative actions, course modifications, and enrolment grants.
        </p>
      </div>

      {logs.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {pageNum > 1 ? 'No audit events on this page' : 'No audit events yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {pageNum > 1 ? 'Return to an earlier page.' : 'Admin actions are recorded here as they happen.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Timestamp</th>
                <th className="p-4">Action</th>
                <th className="p-4">Admin User</th>
                <th className="p-4">Resource</th>
                <th className="p-4 pr-5">Event Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((log: any) => (
                <tr key={log.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="p-4 pl-5 text-jpmuted whitespace-nowrap">
                    {new Date(log.created_at).toLocaleString()}
                  </td>
                  <td className="p-4">
                    <span className="font-mono text-jpblue font-bold px-2 py-0.5 rounded bg-blue-50 border border-blue-100">
                      {log.action}
                    </span>
                  </td>
                  <td className="p-4 font-semibold text-jpdark">
                    {log.user?.full_name || log.user?.email || 'System'}
                  </td>
                  <td className="p-4 text-jpmuted">
                    {log.resource_type ? `${log.resource_type}:${log.resource_id?.substring(0, 6) || ''}` : '—'}
                  </td>
                  <td className="p-4 pr-5 font-mono text-[11px] text-slate-600 max-w-xs truncate">
                    {log.details ? JSON.stringify(log.details) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/audit-logs"
      />
    </div>
  );
}
