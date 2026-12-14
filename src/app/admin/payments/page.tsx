import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { formatCurrency, formatDate } from '@/lib/utils';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { isTestPayment } from '@/lib/payments';

const PAGE_SIZE = 25;

interface AdminPaymentsPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function AdminPaymentsPage({ searchParams }: AdminPaymentsPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const { data: dbPayments, count } = await supabase
    .from('payments')
    .select(
      `
      *,
      student:profiles(full_name, email),
      course:courses(title)
    `,
      { count: 'exact' }
    )
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const payments: any[] = dbPayments || [];
  const totalCount = count ?? payments.length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Payments & Transactions</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Audited log of checkouts, amounts received, and transaction verification statuses.
        </p>
      </div>

      {payments.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {pageNum > 1 ? 'No payments on this page' : 'No payments recorded yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {pageNum > 1 ? 'Return to an earlier page.' : 'Payments appear here once a student completes checkout.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Reference</th>
                <th className="p-4">Student</th>
                <th className="p-4">Course</th>
                <th className="p-4">Amount</th>
                <th className="p-4">Date</th>
                <th className="p-4 text-right pr-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p: any) => (
                <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                  <td data-label="Reference" className="p-4 pl-5 font-mono text-jpblue font-semibold">
                    {p.payment_reference}
                  </td>
                  <td data-label="Student" className="p-4">
                    <div className="font-bold text-jpdark">{p.student?.full_name || 'Student'}</div>
                    <div className="text-[11px] text-jpmuted">{p.student?.email}</div>
                  </td>
                  <td data-label="Course" className="p-4 text-jpdark font-medium max-w-xs truncate">
                    {p.course?.title || 'Unknown Course'}
                  </td>
                  <td data-label="Amount" className="p-4 font-extrabold text-jpdark">
                    {formatCurrency(p.amount, p.currency)}
                  </td>
                  <td data-label="Date" className="p-4 text-jpmuted">{formatDate(p.created_at)}</td>
                  <td data-label="Status" className="p-4 text-right pr-5">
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
        basePath="/admin/payments"
      />
    </div>
  );
}
