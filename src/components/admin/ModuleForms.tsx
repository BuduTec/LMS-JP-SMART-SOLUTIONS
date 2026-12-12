'use client';

import React, { useActionState } from 'react';
import { Plus, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { createModuleAction, updateModuleAction } from '@/actions/curriculum';
import type { FormActionState } from '@/actions/admin';

export function CreateModuleForm({ courseId }: { courseId: string }) {
  const action = createModuleAction.bind(null, courseId);
  const [state, formAction, isPending] = useActionState(action, {} as FormActionState);

  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="module-title">Module Title</Label>
        <Input id="module-title" name="title" required placeholder="e.g. Power Flow Analysis" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="module-description">Description</Label>
        <Textarea
          id="module-description"
          name="description"
          rows={2}
          placeholder="What this module covers"
        />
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
      <Button
        type="submit"
        disabled={isPending}
        className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-1.5"
      >
        <Plus className="h-4 w-4" />
        <span>{isPending ? 'Adding...' : 'Add Module'}</span>
      </Button>
    </form>
  );
}

export function UpdateModuleForm({
  moduleId,
  defaultTitle,
  defaultDescription,
  defaultPublished,
}: {
  moduleId: string;
  defaultTitle: string;
  defaultDescription: string;
  defaultPublished: boolean;
}) {
  const action = updateModuleAction.bind(null, moduleId);
  const [state, formAction, isPending] = useActionState(action, {} as FormActionState);

  return (
    <form action={formAction} className="space-y-3 border-b border-slate-100 pb-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`mod-title-${moduleId}`}>Title</Label>
          <Input id={`mod-title-${moduleId}`} name="title" defaultValue={defaultTitle} required />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`mod-desc-${moduleId}`}>Description</Label>
          <Input id={`mod-desc-${moduleId}`} name="description" defaultValue={defaultDescription} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs font-medium text-jpdark">
        <input
          type="checkbox"
          name="isPublished"
          defaultChecked={defaultPublished}
          className="h-4 w-4"
        />
        Published (visible to students when the course is published)
      </label>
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
      <Button
        type="submit"
        disabled={isPending}
        className="btn-outline text-[11px] py-1.5 px-4 font-bold inline-flex items-center gap-1"
      >
        <Save className="h-3.5 w-3.5" />
        <span>{isPending ? 'Saving...' : 'Save Module'}</span>
      </Button>
    </form>
  );
}
