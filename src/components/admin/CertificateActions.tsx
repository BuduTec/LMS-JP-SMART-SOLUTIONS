'use client';

import React, { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import toast from 'react-hot-toast';
import {
  adminIssueCertificateAction,
  adminReissueCertificateAction,
  adminRevokeCertificateAction,
  searchAdminStudentsAction,
} from '@/actions/admin-ops';
import type { FormActionState } from '@/actions/admin';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Award, Ban, RefreshCw, Search } from 'lucide-react';

type StudentOption = { id: string; full_name: string | null; email: string };

export function CertificateRowActions({
  certificateId,
  certificateNumber,
  isValid,
  callerRole,
}: {
  certificateId: string;
  certificateNumber: string;
  isValid: boolean;
  callerRole: string;
}) {
  const [mode, setMode] = useState<'idle' | 'revoke' | 'reissue'>('idle');
  const [reason, setReason] = useState('');
  const [overrideEligibility, setOverrideEligibility] = useState(false);
  const [isPending, startTransition] = useTransition();
  const isSuperAdmin = callerRole === 'super_admin';

  if (mode === 'revoke') {
    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <input
          type="text"
          value={reason}
          maxLength={300}
          aria-label={`Revocation reason for certificate ${certificateNumber}`}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Revocation reason (required)"
          className="h-11 w-48 max-w-full rounded-lg border border-slate-200 px-3 text-base sm:text-xs text-jpdark"
        />
        <button
          type="button"
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              const res = await adminRevokeCertificateAction(certificateId, reason);
              if (res.error) toast.error(res.error);
              else if (res.success) {
                toast.success(res.success);
                setMode('idle');
                setReason('');
              }
            })
          }
          className="min-h-[44px] rounded-lg bg-rose-600 px-3.5 py-2 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-60"
        >
          {isPending ? 'Revoking...' : 'Confirm Revoke'}
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={() => setMode('idle')}
          className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600"
        >
          Cancel
        </button>
      </div>
    );
  }

  if (mode === 'reissue') {
    return (
      <div className="flex flex-col items-end gap-2">
        {isSuperAdmin && (
          <label className="inline-flex min-h-[44px] items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={overrideEligibility}
              onChange={(e) => setOverrideEligibility(e.target.checked)}
              className="h-4 w-4 accent-[#0B5FFF]"
            />
            <span>Super Admin override if incomplete</span>
          </label>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isPending}
            onClick={() =>
              startTransition(async () => {
                const res = await adminReissueCertificateAction(
                  certificateId,
                  overrideEligibility
                );
                if (res.error) toast.error(res.error);
                else if (res.success) {
                  toast.success(res.success);
                  setMode('idle');
                  setOverrideEligibility(false);
                }
              })
            }
            className="min-h-[44px] rounded-lg bg-emerald-600 px-3.5 py-2 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
          >
            {isPending ? 'Reissuing...' : `Reissue ${certificateNumber}`}
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={() => setMode('idle')}
            className="min-h-[44px] rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {isValid ? (
        <button
          type="button"
          aria-label={`Revoke certificate ${certificateNumber}`}
          onClick={() => setMode('revoke')}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-[11px] font-bold text-rose-700 hover:bg-rose-100"
        >
          <Ban aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Revoke</span>
        </button>
      ) : (
        <button
          type="button"
          aria-label={`Reissue certificate ${certificateNumber}`}
          onClick={() => setMode('reissue')}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
        >
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Reissue</span>
        </button>
      )}
    </div>
  );
}

export function IssueCertificateForm({
  students,
  courses,
  callerRole,
  totalStudentCount,
  certificatesEnabled = true,
}: {
  students: StudentOption[];
  courses: { id: string; title: string }[];
  callerRole: string;
  totalStudentCount?: number;
  certificatesEnabled?: boolean;
}) {
  const [state, formAction, isPending] = useActionState(
    adminIssueCertificateAction,
    {} as FormActionState
  );
  const [studentQuery, setStudentQuery] = useState('');
  const [studentOptions, setStudentOptions] = useState<StudentOption[]>(students || []);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [selectedStudent, setSelectedStudent] = useState<StudentOption | null>(null);
  const [selectedCourseId, setSelectedCourseId] = useState('');
  const [overrideChecked, setOverrideChecked] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const isSuperAdmin = callerRole === 'super_admin';

  useEffect(() => {
    setStudentOptions(students || []);
  }, [students]);

  // Clear the form after a successful issue so a retained Super Admin
  // override / student / course cannot be resubmitted by accident.
  useEffect(() => {
    if (state?.success) {
      setSelectedStudentId('');
      setSelectedStudent(null);
      setSelectedCourseId('');
      setOverrideChecked(false);
      setStudentQuery('');
    }
  }, [state?.success]);

  useEffect(() => {
    const trimmed = studentQuery.trim();
    if (!trimmed) {
      reqIdRef.current += 1;
      setStudentOptions(students || []);
      setSearchError(null);
      setSearching(false);
      return;
    }

    const currentReqId = ++reqIdRef.current;
    const timer = setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      const res = await searchAdminStudentsAction(trimmed);
      if (currentReqId !== reqIdRef.current) return;
      setSearching(false);
      if (res.error) {
        setSearchError(res.error);
      } else if (res.students) {
        setStudentOptions(res.students);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [studentQuery, students]);

  const showTotalHint =
    typeof totalStudentCount === 'number' && totalStudentCount > (students?.length || 0);

  // The Issue button stays disabled until the form can actually submit,
  // with the reason stated next to it instead of a silent dead button /
  // native required-field popup.
  const missingSelections = [
    !selectedStudentId ? 'a student' : null,
    !selectedCourseId ? 'a course' : null,
  ].filter(Boolean) as string[];
  const issueDisabled =
    isPending || !certificatesEnabled || missingSelections.length > 0;
  const issueDisabledReason = !certificatesEnabled
    ? 'Certificate issuance is turned off in Platform Settings. Enable certificates there before issuing.'
    : missingSelections.length > 0
      ? `Select ${missingSelections.join(' and ')} to enable issuing.`
      : null;

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-extrabold text-jpdark flex items-center gap-2">
          <Award aria-hidden="true" className="h-4 w-4 text-jpblue" />
          <span>Issue / Reinstate Student Certificate</span>
        </CardTitle>
        <p className="text-xs text-jpmuted">
          Verifies completion and assessment eligibility via the certificate engine before
          issuing. Only Super Admins may explicitly override eligibility checks.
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

          <div className="space-y-1.5">
            <Label htmlFor="cert-student-search">Find Student</Label>
            <div className="relative">
              <Search aria-hidden="true" className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                id="cert-student-search"
                type="search"
                value={studentQuery}
                onChange={(e) => setStudentQuery(e.target.value)}
                placeholder={
                  showTotalHint
                    ? `Search ${totalStudentCount} students by name or email...`
                    : 'Filter students by name or email...'
                }
                className="h-11 pl-8 text-base sm:text-xs"
              />
            </div>
            {searchError && (
              <p role="alert" className="text-[11px] font-medium text-rose-600">
                {searchError}
              </p>
            )}
            <span role="status" className="sr-only">
              {searching ? 'Searching students' : ''}
            </span>
          </div>

          {/* Student and course selects share one aligned row: same label
              height, same h-11 control height, tops and bottoms level. */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
            <div className="space-y-1.5">
              <Label htmlFor="cert-studentId">Student</Label>
              <select
                id="cert-studentId"
                name="studentId"
                required
                value={selectedStudentId}
                onChange={(e) => {
                  setSelectedStudentId(e.target.value);
                  setSelectedStudent(
                    studentOptions.find((opt) => opt.id === e.target.value) || null
                  );
                }}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-base sm:text-xs bg-white font-semibold"
              >
                <option value="">
                  {searching
                    ? 'Searching students...'
                    : studentOptions.length === 0
                      ? 'No matching students'
                      : `Select student (${studentOptions.length}${showTotalHint && !studentQuery.trim() ? ` of ${totalStudentCount}` : ''})...`}
                </option>
                {selectedStudent &&
                  !studentOptions.some((opt) => opt.id === selectedStudent.id) && (
                    <option value={selectedStudent.id}>
                      {selectedStudent.full_name || selectedStudent.email} ({selectedStudent.email})
                    </option>
                  )}
                {studentOptions.map((student) => (
                  <option key={student.id} value={student.id}>
                    {student.full_name || student.email} ({student.email})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cert-courseId">Course</Label>
              <select
                id="cert-courseId"
                name="courseId"
                required
                value={selectedCourseId}
                onChange={(e) => setSelectedCourseId(e.target.value)}
                className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-base sm:text-xs bg-white font-semibold"
              >
                <option value="">Select course...</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {isSuperAdmin && (
            <label className="inline-flex min-h-[44px] items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                name="overrideEligibility"
                checked={overrideChecked}
                onChange={(e) => setOverrideChecked(e.target.checked)}
                className="h-4 w-4 shrink-0 accent-[#0B5FFF]"
              />
              <span>
                Super Admin override: issue/reinstate even if 90% lesson watch coverage or assessment
                requirements are incomplete
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={issueDisabled}
              aria-describedby={issueDisabledReason ? 'cert-issue-disabled-reason' : undefined}
              className="btn-primary text-xs py-2.5 px-5 font-bold min-h-[44px]"
            >
              {isPending ? 'Processing...' : 'Issue Certificate'}
            </Button>
            {issueDisabledReason && !isPending && (
              <p
                id="cert-issue-disabled-reason"
                role="status"
                className="text-[11px] font-medium text-slate-500"
              >
                {issueDisabledReason}
              </p>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
