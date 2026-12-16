'use client';

import React, { useActionState, useState, useTransition } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import {
  inviteStaffAction,
  updateUserRoleAction,
  toggleUserActiveAction,
  assignCourseInstructorAction,
  sendUserPasswordResetAction,
  resendUserVerificationAction,
} from '@/actions/admin-ops';
import type { FormActionState } from '@/actions/admin';
import type { UserRole } from '@/types';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { UserPlus, KeyRound, MailCheck, ShieldCheck } from 'lucide-react';

export interface StaffDirectoryUser {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  role: UserRole;
  is_active: boolean;
  email_verified: boolean;
  created_at: string;
}

export interface StaffCourseRow {
  id: string;
  title: string;
  slug: string;
  status: string;
  instructor_id: string | null;
  instructor_name: string | null;
}

export function InviteStaffForm({ callerRole }: { callerRole: string }) {
  const [state, formAction, isPending] = useActionState(
    inviteStaffAction,
    {} as FormActionState
  );
  const isSuperAdmin = callerRole === 'super_admin';

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-extrabold text-jpdark flex items-center gap-2">
          <UserPlus className="h-4 w-4 text-jpblue" />
          <span>Invite Staff / Instructor</span>
        </CardTitle>
        <p className="text-xs text-jpmuted">
          Send an invitation email and initialize their academy profile. Only Super Admins can
          invite Admin or Super Admin accounts.
        </p>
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="invite-fullName">Full Name</Label>
              <Input
                id="invite-fullName"
                name="fullName"
                required
                placeholder="Engr. Adaobi Nwosu"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="invite-email">Work Email</Label>
              <Input
                id="invite-email"
                name="email"
                type="email"
                required
                placeholder="adaobi@jpsmartsolutions.com"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="invite-phone">Phone (optional)</Label>
              <Input
                id="invite-phone"
                name="phone"
                type="tel"
                placeholder="+234 800 000 0000"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <select
                id="invite-role"
                name="role"
                defaultValue="instructor"
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white font-semibold"
              >
                <option value="instructor">Instructor</option>
                {isSuperAdmin && <option value="admin">Admin</option>}
                {isSuperAdmin && <option value="super_admin">Super Admin</option>}
              </select>
            </div>
          </div>

          <Button
            type="submit"
            disabled={isPending}
            className="btn-primary text-xs py-2.5 px-5 font-bold min-h-[44px]"
          >
            {isPending ? 'Sending Invitation...' : 'Send Staff Invite'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function UserAccountActions({
  user,
  callerId,
  callerRole,
}: {
  user: StaffDirectoryUser;
  callerId: string;
  callerRole: string;
}) {
  const [selectedRole, setSelectedRole] = useState<UserRole>(user.role);
  const [isPending, startTransition] = useTransition();

  const isSuperAdmin = callerRole === 'super_admin';
  const isTargetAdmin = user.role === 'admin' || user.role === 'super_admin';
  const isSelf = user.id === callerId;
  const canEditRole = !isSelf && (!isTargetAdmin || isSuperAdmin);
  const canToggleActive = !isSelf && (!isTargetAdmin || isSuperAdmin);
  const canTriggerAuthEmails = !isTargetAdmin || isSuperAdmin;

  const handleRoleSave = () => {
    startTransition(async () => {
      const res = await updateUserRoleAction(user.id, selectedRole);
      if (res.error) {
        toast.error(res.error);
        setSelectedRole(user.role);
      } else if (res.success) {
        toast.success(res.success);
      }
    });
  };

  const handleToggleActive = () => {
    startTransition(async () => {
      const res = await toggleUserActiveAction(user.id, !user.is_active);
      if (res.error) toast.error(res.error);
      else if (res.success) toast.success(res.success);
    });
  };

  const handlePasswordReset = () => {
    startTransition(async () => {
      const res = await sendUserPasswordResetAction(user.id);
      if (res.error) toast.error(res.error);
      else if (res.success) toast.success(res.success);
    });
  };

  const handleResendVerify = () => {
    startTransition(async () => {
      const res = await resendUserVerificationAction(user.id);
      if (res.error) toast.error(res.error);
      else if (res.success) toast.success(res.success);
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2 justify-end">
      <div className="flex items-center gap-1.5">
        <select
          aria-label={`Role for ${user.full_name || user.email}`}
          value={selectedRole}
          disabled={!canEditRole || isPending}
          onChange={(e) => setSelectedRole(e.target.value as UserRole)}
          className="h-11 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-jpdark disabled:opacity-60"
        >
          <option value="student">Student</option>
          <option value="instructor">Instructor</option>
          {(isSuperAdmin || user.role === 'admin') && (
            <option value="admin" disabled={!isSuperAdmin}>
              Admin
            </option>
          )}
          {(isSuperAdmin || user.role === 'super_admin') && (
            <option value="super_admin" disabled={!isSuperAdmin}>
              Super Admin
            </option>
          )}
        </select>

        {canEditRole && selectedRole !== user.role && (
          <button
            type="button"
            disabled={isPending}
            onClick={handleRoleSave}
            className="min-h-[44px] rounded-lg bg-jpblue px-3 py-2 text-xs font-bold text-white hover:opacity-95 disabled:opacity-60"
          >
            Save Role
          </button>
        )}
      </div>

      {canTriggerAuthEmails && (
        <>
          <button
            type="button"
            disabled={isPending}
            onClick={handlePasswordReset}
            title="Send password reset link"
            className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <KeyRound className="h-3.5 w-3.5 text-jpblue" />
            <span>Reset PW</span>
          </button>

          {!user.email_verified && (
            <button
              type="button"
              disabled={isPending}
              onClick={handleResendVerify}
              title="Resend signup verification email"
              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <MailCheck className="h-3.5 w-3.5 text-emerald-600" />
              <span>Verify Email</span>
            </button>
          )}
        </>
      )}

      {canToggleActive && (
        <button
          type="button"
          disabled={isPending}
          onClick={handleToggleActive}
          className={`min-h-[44px] rounded-lg px-3 py-2 text-xs font-bold transition-colors disabled:opacity-60 ${
            user.is_active
              ? 'bg-slate-100 text-slate-700 hover:bg-rose-50 hover:text-rose-700'
              : 'bg-emerald-600 text-white hover:bg-emerald-700'
          }`}
        >
          {user.is_active ? 'Deactivate' : 'Reactivate'}
        </button>
      )}

      {user.role === 'student' && (
        <Link
          href={`/admin/students/${user.id}`}
          className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-jpblue hover:bg-blue-50"
        >
          Details
        </Link>
      )}
    </div>
  );
}

export function CourseInstructorRowControl({
  course,
  eligibleInstructors,
}: {
  course: StaffCourseRow;
  eligibleInstructors: StaffDirectoryUser[];
}) {
  const [instructorId, setInstructorId] = useState(course.instructor_id || '');
  const [isPending, startTransition] = useTransition();

  const dirty = instructorId !== (course.instructor_id || '');

  const handleSave = () => {
    startTransition(async () => {
      const res = await assignCourseInstructorAction(
        course.id,
        instructorId || null,
        true
      );
      if (res.error) toast.error(res.error);
      else if (res.success) toast.success(res.success);
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={`Instructor for ${course.title}`}
        value={instructorId}
        disabled={isPending}
        onChange={(e) => setInstructorId(e.target.value)}
        className="h-11 min-w-[210px] flex-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-jpdark"
      >
        <option value="">Unassigned</option>
        {eligibleInstructors.map((inst) => (
          <option key={inst.id} value={inst.id}>
            {inst.full_name || inst.email} ({inst.role})
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={!dirty || isPending}
        onClick={handleSave}
        className="min-h-[44px] rounded-lg bg-jpblue px-3.5 py-2 text-xs font-bold text-white hover:opacity-95 disabled:opacity-40"
      >
        {isPending ? 'Saving...' : 'Assign'}
      </button>
    </div>
  );
}

export function RoleBadge({ role }: { role: string }) {
  const cls =
    role === 'super_admin'
      ? 'bg-purple-50 text-purple-700 border-purple-200'
      : role === 'admin'
        ? 'bg-blue-50 text-jpblue border-blue-200'
        : role === 'instructor'
          ? 'bg-cyan-50 text-cyan-800 border-cyan-200'
          : 'bg-slate-100 text-slate-600 border-slate-200';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${cls}`}
    >
      {(role === 'admin' || role === 'super_admin') && (
        <ShieldCheck className="h-3 w-3" />
      )}
      {role.replace('_', ' ')}
    </span>
  );
}
