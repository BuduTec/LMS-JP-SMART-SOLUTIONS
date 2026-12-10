import React from 'react';
import { createClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';

/**
 * Payment audit log (admin). Read-only view of payment_audit_log
 * (security fix, 11 Dec 2026): every payment initiation, verification,
 * failure, mismatch and webhook event, newest first. Admins only — the
 * page sits under /admin and the table's RLS policy allows admin SELECT.
 */
export default async function PaymentAuditPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login');

  const { data: events } = await supabase
    .from('payment_audit_log')
    .select('id, event, provider, reference, amount_minor, currency, actor_id, details, created_at')
    .order('created_at', { ascending: false })
    .limit(100);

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

      {!events || events.length === 0 ? (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">No payment events yet</p>
          <p className="text-xs text-jpmuted mt-1">
            Events appear here once a checkout is initiated or a webhook arrives.
          </p>
        </div>
      ) : (
        <div className="card-jp overflow-hidden border border-slate-200 bg-white">
          <table className="w-full text-left text-xs">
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
              {(events || []).map((e: any) => (
                <tr key={e.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="p-4 pl-5 whitespace-nowrap text-jpmuted">
                    {new Date(e.created_at).toLocaleString('en-GB')}
                  </td>
                  <td className="p-4">
                    <span className="font-bold text-jpdark">{e.event}</span>
                    {e.provider && (
                      <span className="text-jpmuted"> · {e.provider}</span>
                    )}
                  </td>
                  <td className="p-4 font-mono text-[11px] text-jpdark">
                    {e.reference || '—'}
                  </td>
                  <td className="p-4 whitespace-nowrap font-semibold text-jpdark">
                    {formatAmount(e.amount_minor, e.currency)}
                  </td>
                  <td className="p-4 text-jpmuted break-all">
                    {e.details ? JSON.stringify(e.details) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
