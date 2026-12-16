import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { formatCurrency, formatDate } from '@/lib/utils';
import { isTestPayment } from '@/lib/payments';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { PaymentRowActions } from '@/components/admin/PaymentActions';
import {
  escapeLike,
  isPrivilegedAdminRole,
  isValidUuid,
  sanitizePostgrestSearch,
} from '@/lib/admin-ops-validation';
import { AlertTriangle, Download, ShieldAlert } from 'lucide-react';

const PAGE_SIZE = 25;
const MATCHED_STUDENT_CAP = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateInput(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

interface AdminPaymentsPageProps {
  searchParams: Promise<{
    page?: string;
    q?: string;
    status?: string;
    courseId?: string;
    currency?: string;
    from?: string;
    to?: string;
  }>;
}

export default async function AdminPaymentsPage({ searchParams }: AdminPaymentsPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const q = (params.q || '').trim().slice(0, 120);
  const statusFilter = (params.status || '').trim();
  const courseId = isValidUuid(params.courseId) ? params.courseId!.trim() : '';
  const currencyFilter = (params.currency || '').trim().toUpperCase();
  const fromDate = isValidDateInput((params.from || '').trim())
    ? (params.from || '').trim()
    : '';
  const toDate = isValidDateInput((params.to || '').trim())
    ? (params.to || '').trim()
    : '';
  const rangeStart = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/admin/payments');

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

  const adminSupabase = await createAdminClient();

  const { data: coursesData } = await supabase
    .from('courses')
    .select('id, title')
    .order('title');
  const courses = coursesData || [];

  const safeOrQ = q ? sanitizePostgrestSearch(q) : '';
  const safeLikeQ = q ? escapeLike(q) : '';
  let matchedStudentIds: string[] = [];
  let matchedStudentTotalCount = 0;

  if (safeOrQ) {
    const { data: matchedProfiles, count: matchedProfilesCount } = await adminSupabase
      .from('profiles')
      .select('id', { count: 'exact' })
      .or(`full_name.ilike.%${safeOrQ}%,email.ilike.%${safeOrQ}%`)
      .order('id', { ascending: true })
      .limit(MATCHED_STUDENT_CAP);
    matchedStudentIds = (matchedProfiles || []).map((p) => p.id);
    matchedStudentTotalCount = matchedProfilesCount ?? matchedStudentIds.length;
  }

  let query = supabase
    .from('payments')
    .select(
      `
      *,
      student:profiles(id, full_name, email),
      course:courses(id, title)
    `,
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .order('id', { ascending: false });

  if (['pending', 'successful', 'failed', 'refunded'].includes(statusFilter)) {
    query = query.eq('status', statusFilter);
  }
  if (courseId) {
    query = query.eq('course_id', courseId);
  }
  if (currencyFilter === 'NGN' || currencyFilter === 'USD') {
    query = query.eq('currency', currencyFilter);
  }
  if (fromDate) {
    query = query.gte('created_at', `${fromDate}T00:00:00.000Z`);
  }
  if (toDate) {
    query = query.lte('created_at', `${toDate}T23:59:59.999Z`);
  }
  if (q) {
    if (matchedStudentIds.length > 0 && safeOrQ) {
      query = query.or(
        `payment_reference.ilike.%${safeOrQ}%,student_id.in.(${matchedStudentIds.join(',')})`
      );
    } else if (safeLikeQ) {
      query = query.ilike('payment_reference', `%${safeLikeQ}%`);
    }
  }

  const { data: dbPayments, count } = await query.range(
    rangeStart,
    rangeStart + PAGE_SIZE - 1
  );

  const payments: any[] = dbPayments || [];
  const totalCount = count ?? payments.length;
  const studentMatchTruncated = matchedStudentTotalCount > MATCHED_STUDENT_CAP;

  const exportParams = new URLSearchParams({ type: 'revenue' });
  if (q) exportParams.set('q', q);
  // Only forward filters the page itself honoured; the export route
  // fail-closes (400) on invalid values the page silently ignores.
  if (['pending', 'successful', 'failed', 'refunded'].includes(statusFilter)) exportParams.set('status', statusFilter);
  if (courseId) exportParams.set('courseId', courseId);
  if (currencyFilter === 'NGN' || currencyFilter === 'USD') exportParams.set('currency', currencyFilter);
  if (fromDate) exportParams.set('from', fromDate);
  if (toDate) exportParams.set('to', toDate);

  const extraParams = {
    q: q || undefined,
    status: statusFilter || undefined,
    courseId: courseId || undefined,
    currency: currencyFilter || undefined,
    from: fromDate || undefined,
    to: toDate || undefined,
  };
  const hasFilters = Boolean(
    q || statusFilter || courseId || currencyFilter || fromDate || toDate
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
            Payments &amp; Transactions
          </h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Audited checkouts, server-verified refunds, receipt resends, and CSV revenue exports.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/payments/audit"
            className="btn-outline text-xs py-2.5 px-4 font-bold inline-flex items-center gap-1.5 min-h-[44px]"
          >
            <ShieldAlert className="h-4 w-4 text-jpblue" />
            <span>Payment Audit Log</span>
          </Link>
          <a
            href={`/api/admin/export?${exportParams.toString()}`}
            className="btn-primary text-xs py-2.5 px-4 font-bold inline-flex items-center gap-1.5 min-h-[44px]"
          >
            <Download className="h-4 w-4" />
            <span>Export Revenue CSV</span>
          </a>
        </div>
      </div>

      {/* Filter Bar */}
      <form
        method="GET"
        action="/admin/payments"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
      >
        <div>
          <label
            htmlFor="payments-q"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Reference or Student
          </label>
          <input
            id="payments-q"
            name="q"
            defaultValue={q}
            placeholder="Ref, name, email..."
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="payments-courseId"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Course
          </label>
          <select
            id="payments-courseId"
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
            htmlFor="payments-status"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Status
          </label>
          <select
            id="payments-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="successful">Successful</option>
            <option value="pending">Pending</option>
            <option value="failed">Failed</option>
            <option value="refunded">Refunded</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="payments-currency"
            className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Currency
          </label>
          <select
            id="payments-currency"
            name="currency"
            defaultValue={currencyFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-xs text-jpdark"
          >
            <option value="">All</option>
            <option value="NGN">NGN</option>
            <option value="USD">USD</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="payments-from"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
            >
              From
            </label>
            <input
              id="payments-from"
              name="from"
              type="date"
              defaultValue={fromDate}
              className="w-full h-11 rounded-lg border border-slate-200 px-2 text-xs text-jpdark"
            />
          </div>
          <div>
            <label
              htmlFor="payments-to"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
            >
              To
            </label>
            <input
              id="payments-to"
              name="to"
              type="date"
              defaultValue={toDate}
              className="w-full h-11 rounded-lg border border-slate-200 px-2 text-xs text-jpdark"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="submit"
            className="flex-1 min-h-[44px] rounded-lg bg-jpblue px-4 py-2 text-xs font-bold text-white hover:opacity-95"
          >
            Filter
          </button>
          {hasFilters && (
            <Link
              href="/admin/payments"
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
            Search matched {matchedStudentTotalCount} student profiles; displaying payment matches
            for the first {MATCHED_STUDENT_CAP}. Narrow your query (e.g. full email or payment
            reference) for exact results.
          </span>
        </div>
      )}

      {payments.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {hasFilters
              ? 'No payments match your filters'
              : pageNum > 1
                ? 'No payments on this page'
                : 'No payments recorded yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {hasFilters
              ? 'Try clearing or adjusting your filter criteria.'
              : pageNum > 1
                ? 'Return to an earlier page.'
                : 'Payments appear here once a student completes checkout.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile stacked cards (< md) */}
          <div className="space-y-3 md:hidden">
            {payments.map((p: any) => (
              <div
                key={p.id}
                className="card-jp border border-slate-200 bg-white p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-mono text-xs font-bold text-jpblue break-all">
                    {p.payment_reference}
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                      p.status === 'successful'
                        ? 'bg-emerald-50 text-emerald-700'
                        : p.status === 'pending'
                          ? 'bg-amber-50 text-amber-700'
                          : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {p.status}{isTestPayment(p) ? ' · TEST' : ''}
                  </span>
                </div>

                <div>
                  {p.student?.id ? (
                    <Link
                      href={`/admin/students/${p.student.id}`}
                      className="font-bold text-sm text-jpdark hover:text-jpblue"
                    >
                      {p.student?.full_name || 'Student'}
                    </Link>
                  ) : (
                    <div className="font-bold text-sm text-jpdark">Student</div>
                  )}
                  <div className="text-xs text-jpmuted">{p.student?.email}</div>
                </div>

                <div className="text-xs text-jpdark font-medium">
                  {p.course?.title || 'Unknown Course'}
                </div>

                <div className="flex items-center justify-between text-xs">
                  <span className="font-extrabold text-jpdark">
                    {formatCurrency(p.amount, p.currency)}
                  </span>
                  <span className="text-jpmuted">{formatDate(p.created_at)}</span>
                </div>

                <div className="pt-2 border-t border-slate-100">
                  <PaymentRowActions
                    paymentId={p.id}
                    status={p.status}
                    reference={p.payment_reference}
                    isTest={isTestPayment(p)}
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
                  <th className="p-4 pl-5">Reference</th>
                  <th className="p-4">Student</th>
                  <th className="p-4">Course</th>
                  <th className="p-4">Amount</th>
                  <th className="p-4">Date</th>
                  <th className="p-4">Status</th>
                  <th className="p-4 text-right pr-5">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p: any) => (
                  <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="p-4 pl-5 font-mono text-jpblue font-semibold">
                      {p.payment_reference}
                    </td>
                    <td className="p-4">
                      {p.student?.id ? (
                        <Link
                          href={`/admin/students/${p.student.id}`}
                          className="font-bold text-jpdark hover:text-jpblue hover:underline"
                        >
                          {p.student?.full_name || 'Student'}
                        </Link>
                      ) : (
                        <div className="font-bold text-jpdark">Student</div>
                      )}
                      <div className="text-[11px] text-jpmuted">{p.student?.email}</div>
                    </td>
                    <td className="p-4 text-jpdark font-medium max-w-xs truncate">
                      {p.course?.title || 'Unknown Course'}
                    </td>
                    <td className="p-4 font-extrabold text-jpdark whitespace-nowrap">
                      {formatCurrency(p.amount, p.currency)}
                    </td>
                    <td className="p-4 text-jpmuted whitespace-nowrap">
                      {formatDate(p.created_at)}
                    </td>
                    <td className="p-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          p.status === 'successful'
                            ? 'bg-emerald-50 text-emerald-700'
                            : p.status === 'pending'
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {p.status}{isTestPayment(p) ? ' · TEST' : ''}
                      </span>
                    </td>
                    <td className="p-4 text-right pr-5">
                      <PaymentRowActions
                        paymentId={p.id}
                        status={p.status}
                        reference={p.payment_reference}
                        isTest={isTestPayment(p)}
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
        basePath="/admin/payments"
        extraParams={extraParams}
      />
    </div>
  );
}
