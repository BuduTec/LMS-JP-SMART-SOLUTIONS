'use client';

import React, { useActionState } from 'react';
import { addManager } from '@/actions/community';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AlertCircle, CheckCircle2, UserPlus } from 'lucide-react';

type ActionState = { error?: string; success?: string } | null;

/** Add a community manager for one course, by account email. */
export function AddManagerForm({ courseId }: { courseId: string }) {
  const [state, formAction, isPending] = useActionState(addManager, null as ActionState);

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="courseId" value={courseId} />
      <div className="flex gap-2">
        <Input
          name="email"
          type="email"
          required
          placeholder="manager@example.com"
          className="text-xs flex-1"
        />
        <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-4 font-bold flex items-center gap-1.5 shrink-0">
          <UserPlus className="h-3.5 w-3.5" />
          <span>{isPending ? 'Adding…' : 'Add manager'}</span>
        </Button>
      </div>
      <p className="text-[11px] text-jpmuted">
        The person must already have an Academy account. Managers can pin, lock and remove posts in this
        course’s community.
      </p>
      {state?.error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{state.error}</span>
        </div>
      )}
      {state?.success && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{state.success}</span>
        </div>
      )}
    </form>
  );
}
