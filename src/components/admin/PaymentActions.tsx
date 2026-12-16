'use client';

import React, { useState, useTransition } from 'react';
import toast from 'react-hot-toast';
import {
  refundPaymentAction,
  resendPaymentReceiptAction,
} from '@/actions/admin-ops';
import { Mail, RotateCcw } from 'lucide-react';

export function PaymentRowActions({
  paymentId,
  status,
  reference,
  isTest = false,
}: {
  paymentId: string;
  status: string;
  reference: string;
  isTest?: boolean;
}) {
  const [confirmRefund, setConfirmRefund] = useState(false);
  const [reason, setReason] = useState('');
  const [isPending, startTransition] = useTransition();

  if (isTest) {
    return <span className="text-[11px] text-slate-400">Test payment</span>;
  }

  if (status !== 'successful') {
    return (
      <span className="text-[11px] text-slate-400">
        {status === 'refunded' ? 'Refunded' : 'No actions'}
      </span>
    );
  }

  const handleResendReceipt = () => {
    startTransition(async () => {
      const res = await resendPaymentReceiptAction(paymentId);
      if (res.error) toast.error(res.error);
      else if (res.success) toast.success(res.success);
    });
  };

  const handleRefund = () => {
    startTransition(async () => {
      const res = await refundPaymentAction(paymentId, reason);
      if (res.error) {
        toast.error(res.error);
      } else if (res.success) {
        toast.success(res.success);
        setConfirmRefund(false);
        setReason('');
      }
    });
  };

  if (confirmRefund) {
    return (
      <div className="flex flex-col items-end gap-2">
        <p className="text-[11px] font-semibold text-rose-700">
          Refund {reference}? Server uses recorded amount and revokes enrolment.
        </p>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason (optional)"
            maxLength={300}
            className="h-11 w-44 rounded-lg border border-slate-200 px-3 text-xs text-jpdark"
          />
          <button
            type="button"
            disabled={isPending}
            onClick={handleRefund}
            className="min-h-[44px] rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60"
          >
            {isPending ? 'Refunding...' : 'Confirm Refund'}
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={() => setConfirmRefund(false)}
            className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <button
        type="button"
        disabled={isPending}
        onClick={handleResendReceipt}
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-jpdark hover:bg-slate-50 disabled:opacity-60"
      >
        <Mail className="h-3.5 w-3.5 text-jpblue" />
        <span>Resend Receipt</span>
      </button>

      <button
        type="button"
        disabled={isPending}
        onClick={() => setConfirmRefund(true)}
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
      >
        <RotateCcw className="h-3.5 w-3.5" />
        <span>Refund</span>
      </button>
    </div>
  );
}
