'use client';

import React, { useActionState } from 'react';
import { publishAnnouncement, editAnnouncement } from '@/actions/announcements';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { AlertCircle, CheckCircle2, Megaphone, Save } from 'lucide-react';

type ActionState = { error?: string; success?: string } | null;

export type AnnouncementCourseOption = { id: string; title: string };

export type EditableAnnouncement = {
  id: string;
  title: string;
  body: string;
  is_global: boolean;
  course_id: string | null;
  is_pinned?: boolean;
  published_at?: string | null;
};

/**
 * Create a new announcement, or edit an existing one (title/body, pin
 * and schedule; scope — global vs course — is fixed at creation).
 * Create offers Publish now / Save as draft / Schedule (a future
 * published_at stays hidden until then). Publishing notifies
 * eligible students in-app.
 */
export function AnnouncementForm({
  courses,
  editing,
}: {
  courses: AnnouncementCourseOption[];
  editing?: EditableAnnouncement | null;
}) {
  const action = editing ? editAnnouncement : publishAnnouncement;
  const [state, formAction, isPending] = useActionState(action, null as ActionState);
  const [mode, setMode] = React.useState<'publish' | 'draft' | 'schedule'>('publish');

  // datetime-local value for an existing scheduled publication.
  const scheduledValue = editing?.published_at
    ? new Date(editing.published_at).toISOString().slice(0, 16)
    : '';

  return (
    <Card className="border border-slate-200 bg-white">
      <CardHeader>
        <CardTitle className="text-base font-bold text-jpdark flex items-center gap-2">
          <Megaphone className="h-4 w-4 text-jpblue" />
          <span>{editing ? 'Edit Announcement' : 'Publish New Announcement'}</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-4">
          {editing && <input type="hidden" name="id" value={editing.id} />}
          <div className="space-y-1.5">
            <Label htmlFor="ann-title">Title</Label>
            <Input
              id="ann-title"
              name="title"
              required
              maxLength={200}
              defaultValue={editing?.title ?? ''}
              placeholder="e.g. New ETAP masterclass starts Monday"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ann-body">Message</Label>
            <Textarea
              id="ann-body"
              name="body"
              rows={4}
              required
              maxLength={5000}
              defaultValue={editing?.body ?? ''}
              placeholder="Write the announcement for students…"
            />
          </div>

          {!editing && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="ann-course">Course (for a course announcement)</Label>
                <select
                  id="ann-course"
                  name="courseId"
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 text-sm bg-white"
                  defaultValue=""
                >
                  <option value="">Select a course…</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
                  <input type="checkbox" name="isGlobal" className="h-4 w-4 accent-[#0B5FFF]" />
                  <span>Global — all eligible students</span>
                </label>
              </div>
            </div>
          )}
          {!editing && (
            <p className="text-[11px] text-jpmuted">
              Tick “Global” for a platform-wide announcement, or pick one course. Only administrators
              publish global announcements; course announcements may also be published by an
              authorised manager of that course. Instructors cannot publish announcements.
            </p>
          )}

          <div className="space-y-3 border-t border-slate-100 pt-4">
            {!editing && (
              <div className="space-y-1.5">
                <Label>Publication</Label>
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
                    <input
                      type="radio"
                      name="mode"
                      value="publish"
                      checked={mode === 'publish'}
                      onChange={() => setMode('publish')}
                      className="h-4 w-4 accent-[#0B5FFF]"
                    />
                    <span>Publish now</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
                    <input
                      type="radio"
                      name="mode"
                      value="draft"
                      checked={mode === 'draft'}
                      onChange={() => setMode('draft')}
                      className="h-4 w-4 accent-[#0B5FFF]"
                    />
                    <span>Save as draft</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
                    <input
                      type="radio"
                      name="mode"
                      value="schedule"
                      checked={mode === 'schedule'}
                      onChange={() => setMode('schedule')}
                      className="h-4 w-4 accent-[#0B5FFF]"
                    />
                    <span>Schedule</span>
                  </label>
                </div>
              </div>
            )}
            {(mode === 'schedule' || editing) && (
              <div className="space-y-1.5">
                <Label htmlFor="ann-scheduled">
                  {editing
                    ? 'Change the scheduled publication time (leave blank to keep the current one)'
                    : 'Publish at'}
                </Label>
                <Input
                  id="ann-scheduled"
                  name="scheduledAt"
                  type="datetime-local"
                  defaultValue={editing ? scheduledValue : ''}
                />
              </div>
            )}
            <label className="flex items-center gap-2 text-sm font-semibold text-jpdark cursor-pointer">
              <input
                type="checkbox"
                name="isPinned"
                defaultChecked={editing?.is_pinned ?? false}
                className="h-4 w-4 accent-[#0B5FFF]"
              />
              <span>Pin this announcement to the top</span>
            </label>
          </div>

          {state?.error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{state.error}</span>
            </div>
          )}
          {state?.success && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{state.success}</span>
            </div>
          )}

          <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2.5 px-6 font-bold flex items-center gap-2">
            <Save className="h-4 w-4" />
            <span>{isPending ? 'Saving…' : editing ? 'Save Changes' : mode === 'draft' ? 'Save Draft' : mode === 'schedule' ? 'Schedule Announcement' : 'Publish Announcement'}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
