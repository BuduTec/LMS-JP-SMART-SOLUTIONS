'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { grantManualEnrolment, type FormActionState } from '@/actions/admin';
import { searchAdminStudentsAction } from '@/actions/admin-ops';
import { Plus, Search } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type StudentOption = { id: string; full_name: string | null; email: string };

/**
 * Grant Manual Enrolment form (admin). Client component so the form can
 * use useActionState: a successful grant shows a confirmation naming the
 * student and the course, and a failure shows the error.
 *
 * Includes a server-backed student search input so admins can always locate
 * any student even when initial SSR results are bounded.
 */
export function ManualEnrolmentForm({
  students,
  courses,
  totalStudentCount,
}: {
  students: StudentOption[];
  courses: { id: string; title: string; status: string }[];
  totalStudentCount?: number;
}) {
  const [state, formAction, isPending] = useActionState(
    grantManualEnrolment,
    {} as FormActionState
  );
  const [studentQuery, setStudentQuery] = useState('');
  const [studentOptions, setStudentOptions] = useState<StudentOption[]>(students || []);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  useEffect(() => {
    setStudentOptions(students || []);
  }, [students]);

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

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-bold text-jpdark flex items-center gap-2">
          <Plus className="h-4 w-4 text-jpblue" />
          <span>Grant Manual Enrolment</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
          <div className="space-y-1.5 sm:col-span-1">
            <Label htmlFor="manual-student-search">Find Student</Label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                id="manual-student-search"
                type="search"
                value={studentQuery}
                onChange={(e) => setStudentQuery(e.target.value)}
                placeholder={
                  showTotalHint
                    ? `Search ${totalStudentCount} students...`
                    : 'Filter students by name/email...'
                }
                className="h-11 pl-8 text-xs mb-1.5"
              />
            </div>
            <Label htmlFor="studentId" className="sr-only">
              Select Student
            </Label>
            <select
              id="studentId"
              name="studentId"
              required
              value={selectedStudentId}
              onChange={(e) => setSelectedStudentId(e.target.value)}
              className="w-full h-11 px-3 rounded-xl border border-slate-200 text-xs bg-white"
            >
              <option value="">
                {searching
                  ? 'Searching students...'
                  : studentOptions.length === 0
                    ? 'No matching students'
                    : `Select Student (${studentOptions.length}${showTotalHint && !studentQuery.trim() ? ` of ${totalStudentCount}` : ''})`}
              </option>
              {studentOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name || s.email} ({s.email})
                </option>
              ))}
            </select>
            {searchError && (
              <p className="text-[11px] font-medium text-rose-600">{searchError}</p>
            )}
          </div>

          <div className="space-y-1.5 sm:col-span-1">
            <Label htmlFor="courseId">Select Course</Label>
            <select
              id="courseId"
              name="courseId"
              required
              className="w-full h-11 px-3 rounded-xl border border-slate-200 text-xs bg-white"
            >
              <option value="">Select Course</option>
              {(courses || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({c.status})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5 sm:col-span-1">
            <Label htmlFor="notes">Admin Notes</Label>
            <Input
              id="notes"
              name="notes"
              placeholder="e.g. Bank transfer verified"
              className="h-11 text-xs"
            />
          </div>

          <Button
            type="submit"
            disabled={isPending}
            className="btn-primary text-xs py-2.5 px-5 font-bold min-h-[44px]"
          >
            {isPending ? 'Granting...' : 'Grant Enrolment'}
          </Button>
        </form>
        {state?.error && (
          <p
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-semibold text-rose-700"
          >
            {state.error}
          </p>
        )}
        {state?.success && (
          <p
            role="status"
            className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-semibold text-emerald-700"
          >
            {state.success}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
