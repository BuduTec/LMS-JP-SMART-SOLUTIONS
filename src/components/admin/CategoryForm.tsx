'use client';

import React, { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createCategoryAction, type FormActionState } from '@/actions/admin';

export function CategoryForm() {
  const [state, formAction, isPending] = useActionState(
    createCategoryAction,
    {} as FormActionState
  );

  return (
    <form action={formAction} className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
        <div className="space-y-1">
          <Label htmlFor="name">Category Name</Label>
          <Input
            id="name"
            name="name"
            required
            placeholder="e.g. Substation Automation"
            className="h-10 text-xs"
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="description">Description</Label>
          <Input
            id="description"
            name="description"
            placeholder="IEC 61850 & SCADA engineering courses"
            className="h-10 text-xs"
          />
        </div>

        <Button
          type="submit"
          disabled={isPending}
          className="btn-primary text-xs py-2 px-5 font-bold h-10"
        >
          {isPending ? 'Adding...' : 'Add Category'}
        </Button>
      </div>
      {state?.error && (
        <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {state.error}
        </div>
      )}
      {state?.success && (
        <div className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {state.success}
        </div>
      )}
    </form>
  );
}
