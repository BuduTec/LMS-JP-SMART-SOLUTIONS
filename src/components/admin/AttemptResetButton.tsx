'use client';

import React, { useState, useTransition } from 'react';
import toast from 'react-hot-toast';
import { resetAssessmentAttemptAction } from '@/actions/admin-ops';
import { RotateCcw } from 'lucide-react';

export function AttemptResetButton({
  attemptId,
  label = 'Reset Attempt',
}: {
  attemptId: string;
  label?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const [isPending, startTransition] = useTransition();

  const handleReset = () => {
    startTransition(async () => {
      const res = await resetAssessmentAttemptAction(attemptId, reason);
      if (res.error) {
        toast.error(res.error);
      } else if (res.success) {
        toast.success(res.success);
        setConfirming(false);
        setReason('');
      }
    });
  };

  if (confirming) {
    return (
      <div className="inline-flex flex-wrap items-center gap-1.5">
        <input
          type="text"
          value={reason}
          maxLength={300}
          aria-label="Reset reason"
          onChange={(e) => setReason(e.target.value)}
          placeholder="Reset reason (required)"
          className="h-11 w-40 max-w-full rounded-lg border border-slate-200 px-3 text-base sm:text-xs text-jpdark"
        />
        <button
          type="button"
          disabled={isPending}
          onClick={handleReset}
          className="min-h-[44px] rounded-lg bg-rose-600 px-3 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-60"
        >
          {isPending ? 'Resetting...' : 'Confirm Reset'}
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={() => setConfirming(false)}
          className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setConfirming(true)}
      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
    >
      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
      <span>{label}</span>
    </button>
  );
}
