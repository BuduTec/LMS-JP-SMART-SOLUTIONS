'use client';

import React, { useState, useTransition } from 'react';
import toast from 'react-hot-toast';
import { CheckCircle2 } from 'lucide-react';
import { markLessonComplete } from '@/actions/student';

export function LessonCompleteButton({
  lessonId,
  courseId,
  initialCompleted,
}: {
  lessonId: string;
  courseId: string;
  initialCompleted: boolean;
}) {
  const [completed, setCompleted] = useState(initialCompleted);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const handleClick = () => {
    if (completed || isPending) return;
    setError(null);
    startTransition(async () => {
      try {
        const res = await markLessonComplete(lessonId, courseId);
        if (res?.error) {
          setError(res.error);
          toast.error(res.error);
          return;
        }
        setCompleted(true);
        if (res?.certificateIssued) {
          toast.success('Lesson completed — your course certificate has been issued!');
        } else {
          toast.success('Lesson marked as complete.');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not mark lesson as complete.';
        setError(msg);
        toast.error(msg);
      }
    });
  };

  return (
    <div className="flex flex-col items-end gap-1.5">
      <button
        type="button"
        onClick={handleClick}
        disabled={completed || isPending}
        className={`btn-pill text-xs py-2.5 px-5 font-bold flex items-center gap-2 transition-all ${
          completed
            ? 'bg-emerald-100 text-emerald-800 cursor-default'
            : 'bg-jpblue text-white hover:bg-jpblue-600 shadow-sm disabled:opacity-60'
        }`}
      >
        <CheckCircle2 className="h-4 w-4" />
        <span>
          {completed
            ? 'Lesson Completed'
            : isPending
              ? 'Saving...'
              : 'Mark as Complete'}
        </span>
      </button>
      {error && (
        <p className="text-xs text-red-600 font-medium" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
