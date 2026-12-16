'use client';

import React, { useActionState, useState, useTransition } from 'react';
import toast from 'react-hot-toast';
import {
  updateStudentProfileAction,
  sendUserPasswordResetAction,
  resendUserVerificationAction,
  toggleUserActiveAction,
} from '@/actions/admin-ops';
import type { FormActionState } from '@/actions/admin';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Save, KeyRound, MailCheck } from 'lucide-react';

export function EditStudentProfileForm({
  student,
}: {
  student: {
    id: string;
    full_name: string | null;
    email: string;
    phone: string | null;
    bio: string | null;
  };
}) {
  const [state, formAction, isPending] = useActionState(
    updateStudentProfileAction.bind(null, student.id),
    {} as FormActionState
  );

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-extrabold text-jpdark">
          Edit Student Details
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-4">
          {state?.error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
            >
              {state.error}
            </p>
          )}
          {state?.success && (
            <p
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-700"
            >
              {state.success}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="student-fullName">Full Name</Label>
              <Input
                id="student-fullName"
                name="fullName"
                required
                maxLength={120}
                autoComplete="name"
                defaultValue={student.full_name || ''}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="student-phone">Phone</Label>
              <Input
                id="student-phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                defaultValue={student.phone || ''}
                placeholder="+234 ..."
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="student-bio">Professional Bio</Label>
            <Textarea
              id="student-bio"
              name="bio"
              rows={3}
              maxLength={1000}
              defaultValue={student.bio || ''}
              placeholder="Optional professional background..."
            />
          </div>

          <Button
            type="submit"
            disabled={isPending}
            className="btn-primary text-xs py-2 px-5 font-bold min-h-[44px] inline-flex items-center gap-1.5"
          >
            <Save aria-hidden="true" className="h-4 w-4" />
            <span>{isPending ? 'Saving...' : 'Save Student Profile'}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function StudentAccountQuickActions({
  studentId,
  isActive,
  emailVerified,
}: {
  studentId: string;
  isActive: boolean;
  emailVerified: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const [confirmingDeactivate, setConfirmingDeactivate] = useState(false);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            const res = await sendUserPasswordResetAction(studentId);
            if (res.error) toast.error(res.error);
            else if (res.success) toast.success(res.success);
          })
        }
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-jpdark hover:bg-slate-50 disabled:opacity-60"
      >
        <KeyRound aria-hidden="true" className="h-3.5 w-3.5 text-jpblue" />
        <span>Send Password Reset</span>
      </button>

      {!emailVerified && (
        <button
          type="button"
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              const res = await resendUserVerificationAction(studentId);
              if (res.error) toast.error(res.error);
              else if (res.success) toast.success(res.success);
            })
          }
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-jpdark hover:bg-slate-50 disabled:opacity-60"
        >
          <MailCheck aria-hidden="true" className="h-3.5 w-3.5 text-emerald-600" />
          <span>Resend Verification</span>
        </button>
      )}

      <button
        type="button"
        disabled={isPending}
        onClick={() => {
          if (isActive && !confirmingDeactivate) {
            setConfirmingDeactivate(true);
            return;
          }
          startTransition(async () => {
            const res = await toggleUserActiveAction(studentId, !isActive);
            if (res.error) toast.error(res.error);
            else if (res.success) toast.success(res.success);
            setConfirmingDeactivate(false);
          });
        }}
        className={`inline-flex min-h-[44px] items-center rounded-xl px-4 py-2 text-xs font-bold transition-colors disabled:opacity-60 ${
          isActive
            ? 'bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100'
            : 'bg-emerald-600 text-white hover:bg-emerald-700'
        }`}
      >
        {isActive
          ? confirmingDeactivate
            ? 'Confirm Deactivate?'
            : 'Deactivate Student'
          : 'Reactivate Student'}
      </button>
    </div>
  );
}
