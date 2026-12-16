'use client';

import { useActionState } from 'react';
import { revokeEnrolment, type FormActionState } from '@/actions/admin';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Revoke an enrolment (admin). Client component so the form can use
 * useActionState: a successful revoke shows the confirmation inline and
 * the row flips to Revoked on revalidation; a failure shows the error.
 * Revoking takes the course access back immediately and revokes the
 * student's certificates for that course (security fix, 11 Dec 2026).
 */
export function RevokeEnrolmentForm({ enrolmentId }: { enrolmentId: string }) {
  const [state, formAction, isPending] = useActionState(
    revokeEnrolment,
    {} as FormActionState
  );

  return (
    <div className="flex flex-col items-end gap-1">
      <form action={formAction} className="flex flex-wrap items-center gap-2 justify-end">
        <input type="hidden" name="enrolmentId" value={enrolmentId} />
        <Input
          name="reason"
          placeholder="Reason (optional)"
          className="h-11 w-36 text-xs"
        />
        <Button
          type="submit"
          disabled={isPending}
          variant="outline"
          className="min-h-[44px] h-11 px-4 text-xs font-bold text-red-700 border-red-200 hover:bg-red-50"
        >
          {isPending ? 'Revoking...' : 'Revoke'}
        </Button>
      </form>
      {state?.error && (
        <span className="text-[11px] text-red-700 text-right">{state.error}</span>
      )}
      {state?.success && (
        <span className="text-[11px] text-emerald-700 text-right">{state.success}</span>
      )}
    </div>
  );
}
