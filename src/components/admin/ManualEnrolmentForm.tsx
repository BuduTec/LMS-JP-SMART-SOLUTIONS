'use client';

import { useActionState } from 'react';
import { grantManualEnrolment, type FormActionState } from '@/actions/admin';
import { Plus } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Grant Manual Enrolment form (admin). Client component so the form can
 * use useActionState: a successful grant shows a confirmation naming the
 * student and the course, and a failure shows the error — instead of
 * silently re-rendering the page with no feedback either way (the bug
 * reported 9 Dec 2026).
 *
 * The course dropdown shows each course's status next to its title, so
 * same-titled courses can be told apart — two courses share the title
 * "Power System Optimization Using ETAP Software", and on 9 Dec 2026
 * two manual enrolments went into the seeded draft copy because the
 * dropdown listed titles only.
 */
export function ManualEnrolmentForm({
  students,
  courses,
}: {
  students: { id: string; full_name: string | null; email: string }[];
  courses: { id: string; title: string; status: string }[];
}) {
  const [state, formAction, isPending] = useActionState(
    grantManualEnrolment,
    {} as FormActionState
  );

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-bold text-jpdark flex items-center gap-2">
          <Plus className="h-4 w-4 text-jpblue" />
          <span>Grant Manual Enrolment</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="grid grid-cols-1 sm:grid-cols-4 gap-4 items-end">
          <div className="space-y-1 sm:col-span-1">
            <Label htmlFor="studentId">Select Student</Label>
            <select
              id="studentId"
              name="studentId"
              required
              className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs bg-white"
            >
              <option value="">Select Student</option>
              {(students || []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name || s.email}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 sm:col-span-1">
            <Label htmlFor="courseId">Select Course</Label>
            <select
              id="courseId"
              name="courseId"
              required
              className="w-full h-10 px-3 rounded-xl border border-slate-200 text-xs bg-white"
            >
              <option value="">Select Course</option>
              {(courses || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({c.status})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 sm:col-span-1">
            <Label htmlFor="notes">Admin Notes</Label>
            <Input
              id="notes"
              name="notes"
              placeholder="e.g. Bank transfer verified"
              className="h-10 text-xs"
            />
          </div>

          <Button
            type="submit"
            disabled={isPending}
            className="btn-primary text-xs py-2 px-5 font-bold h-10"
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
