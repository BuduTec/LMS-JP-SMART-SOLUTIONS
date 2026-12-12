'use client';

import React, { useActionState } from 'react';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { createAssessmentAction } from '@/actions/instructor';
import type { FormActionState } from '@/actions/admin';

export function NewAssessmentForm({
  courses,
}: {
  courses: { id: string; title: string }[];
}) {
  const [state, formAction, isPending] = useActionState(
    createAssessmentAction,
    {} as FormActionState
  );

  return (
    <form action={formAction} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="courseId">Associated Course</Label>
        <select
          id="courseId"
          name="courseId"
          required
          className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
        >
          <option value="">Select Course</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {courses.length === 0 && (
          <p className="text-xs text-jpmuted">
            No courses are currently assigned to your account.
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="title">Assessment Title</Label>
        <Input
          id="title"
          name="title"
          required
          placeholder="e.g. ETAP SLD & Load Flow Verification Quiz"
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="description">Instructions & Description</Label>
        <Textarea
          id="description"
          name="description"
          rows={3}
          placeholder="Read all calculation questions carefully before submitting..."
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="passMark">Pass Mark (%)</Label>
          <Input
            id="passMark"
            name="passMark"
            type="number"
            defaultValue="70"
            min="50"
            max="100"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="timeLimit">Time Limit (mins)</Label>
          <Input
            id="timeLimit"
            name="timeLimit"
            type="number"
            placeholder="e.g. 30 (or blank)"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="maxAttempts">Max Attempts</Label>
          <Input
            id="maxAttempts"
            name="maxAttempts"
            type="number"
            defaultValue="3"
          />
        </div>
      </div>

      {state?.error && (
        <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {state.error}
        </div>
      )}

      <div className="pt-2">
        <Button
          type="submit"
          disabled={isPending || courses.length === 0}
          className="btn-primary text-xs py-2.5 px-6 font-bold flex items-center gap-2"
        >
          <Save className="h-4 w-4" />
          <span>{isPending ? 'Saving...' : 'Save Assessment'}</span>
        </Button>
      </div>
    </form>
  );
}
