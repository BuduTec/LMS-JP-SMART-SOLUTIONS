'use client';

import { useActionState, useState } from 'react';
import { Plus, Save } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { createLesson, updateLesson } from '@/actions/curriculum';
import type { FormActionState } from '@/actions/admin';
import type { Lesson } from '@/types';

const LESSON_TYPE_OPTIONS = [
  { value: 'video', label: 'Video Lesson' },
  { value: 'text', label: 'Text Lesson' },
  { value: 'pdf', label: 'PDF / Download' },
  { value: 'resource', label: 'Resource' },
  { value: 'live_class', label: 'Live Class' },
  { value: 'quiz', label: 'Quiz' },
] as const;

type LessonType = (typeof LESSON_TYPE_OPTIONS)[number]['value'];

export function LessonForm({
  lesson,
  moduleId,
}: {
  lesson?: Lesson;
  moduleId: string;
}) {
  const isEdit = !!lesson;
  const [lessonType, setLessonType] = useState<LessonType>(
    (lesson?.type as LessonType) ?? 'video'
  );
  const [contentValue, setContentValue] = useState<string>(lesson?.content ?? '');
  const action = lesson
    ? updateLesson.bind(null, lesson.id)
    : createLesson.bind(null, moduleId);
  const [state, formAction, isPending] = useActionState(action, {} as FormActionState);
  const formKey = lesson?.id ?? `new-${moduleId}`;

  return (
    <form
      action={formAction}
      className={isEdit ? 'mt-3 space-y-3 border-t pt-3' : 'space-y-3'}
    >
      <div>
        <Label htmlFor={`lessonTitle-${formKey}`}>Title</Label>
        <Input
          id={`lessonTitle-${formKey}`}
          name="title"
          defaultValue={lesson?.title ?? ''}
          placeholder="e.g. Introduction to Load Flow"
          required
          className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white"
        />
      </div>
      <div>
        <Label htmlFor={`lessonType-${formKey}`}>Type</Label>
        <select
          id={`lessonType-${formKey}`}
          name="type"
          value={lessonType}
          onChange={(e) => setLessonType(e.target.value as LessonType)}
          className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white"
        >
          {LESSON_TYPE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {lessonType === 'video' && (
        <div>
          <Label htmlFor={`youtubeVideoId-${formKey}`}>YouTube video ID</Label>
          <Input
            id={`youtubeVideoId-${formKey}`}
            name="youtubeVideoId"
            defaultValue={lesson?.video_youtube_id ?? ''}
            placeholder="e.g. dQw4w9WgXcQ or a full YouTube link"
            className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white"
          />
          <p className="text-xs text-slate-500 mt-1">
            Paste the 11-character ID or the full link of the Unlisted
            YouTube video. The video is checked when you save. Leave empty
            for a video lesson with no video yet.
          </p>
        </div>
      )}
      {lessonType === 'pdf' ? (
        <div>
          <Label htmlFor={`lessonContent-${formKey}`}>PDF URL</Label>
          <Input
            id={`lessonContent-${formKey}`}
            name="content"
            value={contentValue}
            onChange={(e) => setContentValue(e.target.value)}
            placeholder="https://... or /files/guide.pdf"
            className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white"
          />
          <p className="text-xs text-slate-500 mt-1">
            Enter a valid http(s) URL or a relative path starting with /.
          </p>
        </div>
      ) : lessonType === 'text' || lessonType === 'resource' ? (
        <div>
          <Label htmlFor={`lessonContent-${formKey}`}>
            {lessonType === 'text' ? 'Lesson Content' : 'Resource Content / Notes'}
          </Label>
          <Textarea
            id={`lessonContent-${formKey}`}
            name="content"
            value={contentValue}
            onChange={(e) => setContentValue(e.target.value)}
            rows={4}
            placeholder={
              lessonType === 'text'
                ? 'Write the full text lesson body...'
                : 'Notes, reading instructions, or reference details...'
            }
            className="w-full min-h-[96px] px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
          />
        </div>
      ) : (
        <input type="hidden" name="content" value={contentValue} />
      )}
      <div>
        <Label htmlFor={`lessonDuration-${formKey}`}>Duration (minutes)</Label>
        <Input
          id={`lessonDuration-${formKey}`}
          name="durationMinutes"
          type="number"
          min={0}
          defaultValue={lesson?.duration_minutes ?? ''}
          placeholder="e.g. 45"
          className="w-full h-10 px-3 rounded-xl border border-slate-200 text-sm bg-white"
        />
      </div>
      <div>
        <Label htmlFor={`lessonDescription-${formKey}`}>Description</Label>
        <Textarea
          id={`lessonDescription-${formKey}`}
          name="description"
          defaultValue={lesson?.description ?? ''}
          placeholder="Optional description"
          className="w-full min-h-[72px] px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
        />
      </div>
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          name="isPreview"
          id={`isPreview-${formKey}`}
          defaultChecked={lesson?.is_preview ?? false}
          className="h-4 w-4 rounded border-slate-300 accent-emerald-600"
        />
        <Label htmlFor={`isPreview-${formKey}`}>Free preview</Label>
      </div>
      {isEdit && (
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            name="isPublished"
            id={`isPublished-${formKey}`}
            defaultChecked={lesson?.is_published ?? false}
            className="h-4 w-4 rounded border-slate-300 accent-emerald-600"
          />
          <Label htmlFor={`isPublished-${formKey}`}>Published</Label>
        </div>
      )}
      {state?.error && (
        <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {state.error}
        </div>
      )}
      {state?.success && (
        <div className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          {state.success}
        </div>
      )}
      <Button
        type="submit"
        size="sm"
        disabled={isPending}
        className="inline-flex items-center gap-2"
      >
        {isEdit ? <Save className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
        {isPending
          ? isEdit
            ? 'Saving...'
            : 'Adding...'
          : isEdit
            ? 'Save Lesson'
            : 'Add Lesson'}
      </Button>
    </form>
  );
}
