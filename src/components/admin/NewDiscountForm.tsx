'use client';

import React, { useActionState } from 'react';
import Link from 'next/link';
import { Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createDiscountCodeAction, type DiscountFormState } from '@/actions/discount';

export function NewDiscountForm({
  courses,
}: {
  courses: { id: string; title: string }[];
}) {
  const [state, formAction, isPending] = useActionState(
    createDiscountCodeAction,
    {} as DiscountFormState
  );

  return (
    <form action={formAction} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="code">Discount Code</Label>
        <Input
          id="code"
          name="code"
          required
          placeholder="e.g. BLACKFRIDAY50"
          className="uppercase"
        />
        <p className="text-[11px] text-jpmuted">Letters and numbers; saved in uppercase.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="discount_type">Discount Type</Label>
          <select
            id="discount_type"
            name="discount_type"
            className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
            defaultValue="percentage"
          >
            <option value="percentage">Percentage off</option>
            <option value="fixed">Fixed amount off (NGN)</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="value">Value</Label>
          <Input
            id="value"
            name="value"
            type="number"
            step="any"
            min="0"
            required
            placeholder="e.g. 20 for 20% or 10000 for ₦10,000 off"
          />
          <p className="text-[11px] text-jpmuted">Percentage must be 1–100. Fixed amount is in NGN.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="applies_to">Applies To</Label>
          <select
            id="applies_to"
            name="applies_to"
            className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
            defaultValue="all"
          >
            <option value="all">All courses</option>
            <option value="course">One course</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="course_id">Course (only when &quot;One course&quot;)</Label>
          <select
            id="course_id"
            name="course_id"
            className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
            defaultValue=""
          >
            <option value="">Select a course</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="max_uses">Max Uses (optional)</Label>
          <Input
            id="max_uses"
            name="max_uses"
            type="number"
            min="1"
            step="1"
            placeholder="Leave empty for unlimited"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="valid_from">Valid From (optional)</Label>
          <Input id="valid_from" name="valid_from" type="datetime-local" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="valid_until">Valid Until (optional)</Label>
          <Input id="valid_until" name="valid_until" type="datetime-local" />
        </div>
      </div>

      {state?.error && (
        <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {state.error}
        </div>
      )}

      <div className="pt-2 flex items-center gap-3">
        <Button
          type="submit"
          disabled={isPending}
          className="btn-primary text-xs py-2.5 px-6 font-bold flex items-center gap-2"
        >
          <Save className="h-4 w-4" />
          <span>{isPending ? 'Creating...' : 'Create Discount Code'}</span>
        </Button>
        <Link href="/admin/discounts" className="btn-outline text-xs py-2.5 px-5 font-bold">
          Cancel
        </Link>
      </div>
    </form>
  );
}
