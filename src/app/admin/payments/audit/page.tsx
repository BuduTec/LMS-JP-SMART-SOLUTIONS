import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';

const PAGE_SIZE = 25;

interface PaymentAuditPageProps {
  searchParams: Promise<{ page?: string }>;
}

export default async function PaymentAuditPage({ searchParams }: PaymentAuditPageProps) {
  const { page } = await searchParams;
  const pageNum = parsePageParam(page);
  const from = (pageNum - 1) * PAGE_SIZE;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: events, count } = await supabase
    .from('payment_audit_log')
    .select('id, event, provider, reference, amount_minor, currency, actor_id, details, created_at', {
      count: 'exact',
    })
    .order('created_at', { ascending: false })
    .range(from, from + PAGE_SIZE - 1);

  const rows = events || [];
  const totalCount = count ?? rows.length;

  const formatAmount = (minor: number | null, currency: string | null) => {
    if (minor === null || minor === undefined) return '—';
    const major = (minor / 100).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    if (currency === 'NGN') return `₦${major}`;
    if (currency === 'USD') return `$${major}`;
    return `${major} ${currency ?? ''}`.trim();
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Payment Audit Log</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Append-only record of payment events: initiations, verifications,
          failures, mismatches and webhook deliveries. Newest first.
        </p>
      </div>

      {rows.length === 0 ? (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {pageNum > 1 ? 'No payment events on this page' : 'No payment events yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {pageNum > 1
              ? 'Return to an earlier page.'
              : 'Events appear here once a checkout is initiated or a webhook arrives.'}
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-x-auto border border-slate-200 bg-white">
          <table className="table-cards w-full text-left text-xs md:min-w-[640px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
              <tr>
                <th className="p-4 pl-5">Time</th>
                <th className="p-4">Event</th>
                <th className="p-4">Reference</th>
                <th className="p-4">Amount</th>
                <th className="p-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((e: any) => (
                <tr key={e.id} className="hover:bg-slate-50/70 transition-colors">
                  <td data-label="Time" className="p-4 pl-5 whitespace-nowrap text-jpmuted">
                    {new Date(e.created_at).toLocaleString('en-GB')}
                  </td>
                  <td data-label="Event" className="p-4">
                    <span className="font-bold text-jpdark">{e.event}</span>
                    {e.provider && (
                      <span className="text-jpmuted"> · {e.provider}</span>
                    )}
                  </td>
                  <td data-label="Reference" className="p-4 font-mono text-[11px] text-jpdark">
                    {e.reference || '—'}
                  </td>
                  <td data-label="Amount" className="p-4 whitespace-nowrap font-semibold text-jpdark">
                    {formatAmount(e.amount_minor, e.currency)}
                  </td>
                  <td data-label="Details" className="p-4 text-jpmuted break-all">
                    {e.details ? JSON.stringify(e.details) : '—'}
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
        basePath="/admin/payments/audit"
      />
    </div>
  );
}
