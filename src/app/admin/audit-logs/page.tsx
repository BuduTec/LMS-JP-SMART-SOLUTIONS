import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { ALL_AUDIT_ACTIONS, type AuditOutcome } from '@/lib/audit';
import { escapeLike, isPrivilegedAdminRole } from '@/lib/admin-ops-validation';

const PAGE_SIZE = 25;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_OUTCOMES = new Set<AuditOutcome>(['success', 'failure', 'denied']);

interface AdminAuditLogsPageProps {
  searchParams: Promise<{
    page?: string;
    action?: string;
    actor?: string;
    resource?: string;
    from?: string;
    to?: string;
    outcome?: string;
  }>;
}

interface AuditLogViewerRow {
  id: string;
  user_id: string | null;
  action: string;
  actor_role?: string | null;
  outcome?: AuditOutcome | string | null;
  resource_type: string | null;
  resource_id: string | null;
  details: Record<string, unknown> | null;
  ip_address: unknown;
  request_id?: string | null;
  user_agent?: string | null;
  created_at: string;
  user?: { full_name: string | null; email: string | null } | null;
}


function isValidDateInput(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function outcomeBadgeClass(outcome?: string | null): string {
  if (outcome === 'denied') {
    return 'bg-rose-50 text-rose-700 border-rose-200';
  }
  if (outcome === 'failure') {
    return 'bg-amber-50 text-amber-800 border-amber-200';
  }
  return 'bg-emerald-50 text-emerald-700 border-emerald-200';
}

function formatDetailsPreview(details: Record<string, unknown> | null): string {
  if (!details) return 'No extra payload';
  const keys = Object.keys(details);
  if (keys.length === 0) return 'Empty payload';
  const raw = JSON.stringify(details);
  return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
}

export default async function AdminAuditLogsPage({
  searchParams,
}: AdminAuditLogsPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const actionFilter = (params.action || '').trim();
  const actorFilter = (params.actor || '').trim();
  const resourceFilter = (params.resource || '').trim();
  const fromDate = isValidDateInput((params.from || '').trim())
    ? (params.from || '').trim()
    : '';
  const toDate = isValidDateInput((params.to || '').trim())
    ? (params.to || '').trim()
    : '';
  const rawOutcome = (params.outcome || '').trim();
  const outcomeFilter = VALID_OUTCOMES.has(rawOutcome as AuditOutcome)
    ? (rawOutcome as AuditOutcome)
    : '';

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?redirect=/admin/audit-logs');
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();

  if (
    !profile ||
    profile.is_active === false ||
    !isPrivilegedAdminRole(profile.role)
  ) {
    redirect('/student/dashboard');
  }

  let matchedActorIds: string[] | null = null;
  let filterForcesEmpty = false;

  if (actorFilter) {
    if (UUID_RE.test(actorFilter)) {
      matchedActorIds = [actorFilter];
    } else if (actorFilter.toLowerCase() !== 'system') {
      const pattern = `%${escapeLike(actorFilter)}%`;
      const [{ data: byName }, { data: byEmail }] = await Promise.all([
        supabase.from('profiles').select('id').ilike('full_name', pattern).order('id', { ascending: true }).limit(50),
        supabase.from('profiles').select('id').ilike('email', pattern).order('id', { ascending: true }).limit(50),
      ]);
      const idSet = new Set<string>();
      for (const row of byName || []) idSet.add(row.id);
      for (const row of byEmail || []) idSet.add(row.id);
      matchedActorIds = Array.from(idSet);
      if (matchedActorIds.length === 0) {
        filterForcesEmpty = true;
      }
    }
  }

  let logs: AuditLogViewerRow[] = [];
  let totalCount = 0;
  let queryError: string | null = null;

  if (!filterForcesEmpty) {
    const rangeStart = (pageNum - 1) * PAGE_SIZE;
    let query = supabase
      .from('audit_logs')
      .select(
        `
        *,
        user:profiles(full_name, email)
      `,
        { count: 'exact' }
      )
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (actionFilter) {
      query = query.ilike('action', `%${escapeLike(actionFilter)}%`);
    }
    if (outcomeFilter) {
      query = query.eq('outcome', outcomeFilter);
    }
    if (actorFilter.toLowerCase() === 'system') {
      query = query.is('user_id', null);
    } else if (matchedActorIds && matchedActorIds.length > 0) {
      query = query.in('user_id', matchedActorIds);
    }
    if (resourceFilter) {
      if (resourceFilter.includes(':')) {
        const colonIdx = resourceFilter.indexOf(':');
        const resType = resourceFilter.slice(0, colonIdx).trim();
        const resId = resourceFilter.slice(colonIdx + 1).trim();
        if (resType) {
          query = query.ilike('resource_type', `%${escapeLike(resType)}%`);
        }
        if (resId) {
          query = query.ilike('resource_id', `${escapeLike(resId)}%`);
        }
      } else if (UUID_RE.test(resourceFilter)) {
        query = query.eq('resource_id', resourceFilter);
      } else {
        query = query.ilike('resource_type', `%${escapeLike(resourceFilter)}%`);
      }
    }
    if (fromDate) {
      query = query.gte('created_at', `${fromDate}T00:00:00.000Z`);
    }
    if (toDate) {
      query = query.lte('created_at', `${toDate}T23:59:59.999Z`);
    }

    const { data: dbLogs, count, error } = await query.range(
      rangeStart,
      rangeStart + PAGE_SIZE - 1
    );

    if (error) {
      queryError = error.message || 'Could not load audit logs.';
    } else {
      logs = (dbLogs as unknown as AuditLogViewerRow[]) || [];
      totalCount = count ?? logs.length;
    }
  }

  const hasActiveFilters = Boolean(
    actionFilter ||
      actorFilter ||
      resourceFilter ||
      fromDate ||
      toDate ||
      outcomeFilter
  );

  const extraParams = {
    action: actionFilter || undefined,
    actor: actorFilter || undefined,
    resource: resourceFilter || undefined,
    from: fromDate || undefined,
    to: toDate || undefined,
    outcome: outcomeFilter || undefined,
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
          Security &amp; Audit Logs
        </h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Append-only record of administrative actions, course modifications, enrolment updates,
          and discount code changes (database-enforced once the audit hardening migration is applied).
        </p>
      </div>

      <form
        method="GET"
        action="/admin/audit-logs"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
      >
        <div>
          <label
            htmlFor="audit-filter-action"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Action
          </label>
          <input
            id="audit-filter-action"
            name="action"
            list="audit-action-options"
            defaultValue={actionFilter}
            placeholder="e.g. enrolment.granted"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark focus:outline-none focus:ring-2 focus:ring-jpblue/30"
          />
          <datalist id="audit-action-options">
            {ALL_AUDIT_ACTIONS.map((act) => (
              <option key={act} value={act} />
            ))}
          </datalist>
        </div>

        <div>
          <label
            htmlFor="audit-filter-outcome"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Outcome
          </label>
          <select
            id="audit-filter-outcome"
            name="outcome"
            defaultValue={outcomeFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark focus:outline-none focus:ring-2 focus:ring-jpblue/30"
          >
            <option value="">All outcomes</option>
            <option value="success">success</option>
            <option value="failure">failure</option>
            <option value="denied">denied</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="audit-filter-actor"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Actor
          </label>
          <input
            id="audit-filter-actor"
            name="actor"
            defaultValue={actorFilter}
            placeholder="Name, email, UUID, or system"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark focus:outline-none focus:ring-2 focus:ring-jpblue/30"
          />
        </div>

        <div>
          <label
            htmlFor="audit-filter-resource"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Resource
          </label>
          <input
            id="audit-filter-resource"
            name="resource"
            defaultValue={resourceFilter}
            placeholder="course, enrolment:id, UUID"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark focus:outline-none focus:ring-2 focus:ring-jpblue/30"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="audit-filter-from"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
            >
              From
            </label>
            <input
              id="audit-filter-from"
              name="from"
              type="date"
              defaultValue={fromDate}
              className="w-full h-11 rounded-lg border border-slate-200 px-2 text-xs text-jpdark focus:outline-none focus:ring-2 focus:ring-jpblue/30"
            />
          </div>
          <div>
            <label
              htmlFor="audit-filter-to"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
            >
              To
            </label>
            <input
              id="audit-filter-to"
              name="to"
              type="date"
              defaultValue={toDate}
              className="w-full h-11 rounded-lg border border-slate-200 px-2 text-xs text-jpdark focus:outline-none focus:ring-2 focus:ring-jpblue/30"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="submit"
            className="flex-1 min-h-[44px] rounded-lg bg-jpblue px-3 py-2 text-xs font-bold text-white hover:opacity-95 transition-opacity"
          >
            Apply filters
          </button>
          {hasActiveFilters && (
            <Link
              href="/admin/audit-logs"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
        </div>
      </form>

      {queryError ? (
        <div className="card-jp border border-rose-200 bg-rose-50 p-6 text-xs text-rose-800">
          <p className="font-bold">Could not load audit logs</p>
          <p className="mt-1">{queryError}</p>
        </div>
      ) : logs.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {hasActiveFilters
              ? 'No audit events match your filters'
              : pageNum > 1
                ? 'No audit events on this page'
                : 'No audit events yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {hasActiveFilters
              ? 'Try clearing or broadening one or more filter fields.'
              : pageNum > 1
                ? 'Return to an earlier page.'
                : 'Admin actions are recorded here as they happen.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Timestamp</th>
                <th className="p-4">Action &amp; Outcome</th>
                <th className="p-4">Actor</th>
                <th className="p-4">Resource</th>
                <th className="p-4 pr-5">Event Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 align-top">
              {logs.map((log) => {
                const outcomeValue = log.outcome || 'success';
                const actorName =
                  log.user?.full_name || log.user?.email || 'System';
                const ipDisplay =
                  typeof log.ip_address === 'string' ? log.ip_address : null;

                return (
                  <tr
                    key={log.id}
                    className="hover:bg-slate-50/70 transition-colors"
                  >
                    <td className="p-4 pl-5 text-jpmuted whitespace-nowrap">
                      <div>{new Date(log.created_at).toLocaleString()}</div>
                      {log.request_id && (
                        <div
                          className="mt-1 font-mono text-[10px] text-slate-400"
                          title={`Request ID: ${log.request_id}`}
                        >
                          req:{log.request_id.slice(0, 12)}
                        </div>
                      )}
                    </td>

                    <td className="p-4 whitespace-nowrap">
                      <div className="flex flex-col items-start gap-1.5">
                        <span className="font-mono text-jpblue font-bold px-2 py-0.5 rounded bg-blue-50 border border-blue-100">
                          {log.action}
                        </span>
                        <span
                          className={`font-mono text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${outcomeBadgeClass(
                            outcomeValue
                          )}`}
                        >
                          {outcomeValue}
                        </span>
                      </div>
                    </td>

                    <td className="p-4">
                      <div className="font-semibold text-jpdark">
                        {actorName}
                      </div>
                      {(log.actor_role || ipDisplay) && (
                        <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                          {[log.actor_role, ipDisplay]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                    </td>

                    <td className="p-4 text-jpmuted">
                      {log.resource_type || log.resource_id ? (
                        <div className="font-mono text-[11px]">
                          <span className="font-semibold text-slate-700">
                            {log.resource_type || 'resource'}
                          </span>
                          {log.resource_id && (
                            <div
                              className="text-[10px] text-slate-500 break-all max-w-[180px]"
                              title={log.resource_id}
                            >
                              {log.resource_id}
                            </div>
                          )}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>

                    <td className="p-4 pr-5 min-w-[260px] max-w-md">
                      {log.details ? (
                        <details className="group">
                          <summary className="cursor-pointer list-none font-mono text-[11px] text-slate-700 hover:text-jpblue">
                            <span className="underline decoration-dotted">
                              {formatDetailsPreview(log.details)}
                            </span>
                          </summary>
                          <pre className="mt-2 max-h-60 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-700 whitespace-pre-wrap break-words">
                            {JSON.stringify(log.details, null, 2)}
                          </pre>
                        </details>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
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
        basePath="/admin/audit-logs"
        extraParams={extraParams}
      />
    </div>
  );
}
