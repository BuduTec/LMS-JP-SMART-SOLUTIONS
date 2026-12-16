'use client';

import React, { useState, useTransition } from 'react';
import toast from 'react-hot-toast';

export type ActionResult =
  | { error?: string; success?: string | boolean }
  | void
  | null
  | undefined;

interface InlineActionButtonProps {
  action: () => Promise<ActionResult>;
  className?: string;
  title?: string;
  disabled?: boolean;
  pendingText?: string;
  successMessage?: string;
  requireConfirm?: boolean;
  confirmText?: string;
  children: React.ReactNode;
}

function isNextRedirect(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const digest = (err as { digest?: unknown }).digest;
  return typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT');
}

export function InlineActionButton({
  action,
  className,
  title,
  disabled = false,
  pendingText,
  successMessage,
  requireConfirm = false,
  confirmText = 'Confirm',
  children,
}: InlineActionButtonProps) {
  const [isPending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);

  const runAction = () => {
    startTransition(async () => {
      try {
        const res = await action();
        if (res && typeof res === 'object' && res.error) {
          toast.error(res.error);
          return;
        }
        const msg =
          res && typeof res === 'object' && typeof res.success === 'string'
            ? res.success
            : successMessage;
        if (msg) {
          toast.success(msg);
        }
      } catch (err) {
        if (isNextRedirect(err)) throw err;
        toast.error(
          err instanceof Error && err.message
            ? err.message
            : 'Something went wrong. Please try again.'
        );
      } finally {
        setConfirming(false);
      }
    });
  };

  if (requireConfirm && confirming) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <button
          type="button"
          onClick={runAction}
          disabled={isPending || disabled}
          className="inline-flex min-h-[44px] items-center text-xs font-bold px-3 py-2 rounded-lg bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-60"
        >
          {isPending ? pendingText || 'Working...' : confirmText}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={isPending}
          className="inline-flex min-h-[44px] items-center text-xs font-semibold text-slate-600 hover:text-slate-800 px-3 py-2"
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      title={title}
      disabled={isPending || disabled}
      onClick={() => {
        if (requireConfirm) {
          setConfirming(true);
        } else {
          runAction();
        }
      }}
      className={className}
    >
      {isPending && pendingText ? pendingText : children}
    </button>
  );
}
