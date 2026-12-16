'use client';

import React, { useActionState } from 'react';
import {
  bulkEnrolAction,
  bulkNotifyAction,
  createAssignmentAction,
  gradeSubmissionAction,
  importUsersCsvAction,
  replyContactMessageAction,
  requestBroadcastLiveSendAction,
  saveBroadcastDraftAction,
  sendBroadcastTestAction,
  updateContactMessageAction,
} from '@/actions/admin-item5';
import type { FormActionState } from '@/actions/admin';

const inputCls =
  'w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm min-h-[44px] bg-white';
const labelCls = 'block text-xs font-bold text-jpdark mb-1';
const btnCls =
  'inline-flex min-h-[44px] items-center rounded-xl bg-jpblue px-4 py-2 text-sm font-bold text-white hover:opacity-90 disabled:opacity-60';
const btnGhostCls =
  'inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-jpdark hover:bg-slate-50 disabled:opacity-60';

function Feedback({ state }: { state: FormActionState }) {
  if (state?.error) {
    return <p className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700">{state.error}</p>;
  }
  if (state?.success) {
    return <p className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-700">{state.success}</p>;
  }
  return null;
}

export function ContactUpdateForm({
  id, status, internalNote, assignedTo, staff,
}: {
  id: string;
  status: string;
  internalNote: string | null;
  assignedTo: string | null;
  staff: { id: string; label: string }[];
}) {
  const [state, action, pending] = useActionState(updateContactMessageAction, {} as FormActionState);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor={`status-${id}`}>Status</label>
          <select id={`status-${id}`} name="status" defaultValue={status} className={inputCls}>
            <option value="new">New</option>
            <option value="read">Read</option>
            <option value="replied">Replied</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor={`assigned-${id}`}>Assigned to</label>
          <select id={`assigned-${id}`} name="assignedTo" defaultValue={assignedTo || ''} className={inputCls}>
            <option value="">Unassigned</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className={labelCls} htmlFor={`note-${id}`}>Internal note (never sent to the sender)</label>
        <textarea id={`note-${id}`} name="internalNote" defaultValue={internalNote || ''} rows={2} maxLength={2000} className={inputCls} />
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className={btnGhostCls}>
        {pending ? 'Saving…' : 'Save status / note'}
      </button>
    </form>
  );
}

export function ContactReplyForm({ id, alreadyReplied }: { id: string; alreadyReplied: boolean }) {
  const [state, action, pending] = useActionState(replyContactMessageAction, {} as FormActionState);
  if (alreadyReplied) {
    return <p className="text-xs text-jpmuted">Already replied. Duplicate replies are blocked to avoid spamming the sender.</p>;
  }
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      <div>
        <label className={labelCls} htmlFor={`reply-${id}`}>Reply by email (step-up verification required)</label>
        <textarea id={`reply-${id}`} name="body" rows={5} minLength={10} maxLength={5000} required className={inputCls} placeholder="Write in short paragraphs…" />
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className={btnCls}>
        {pending ? 'Sending…' : 'Send reply email'}
      </button>
    </form>
  );
}

export function BulkActionsForms({
  students, courses,
}: {
  students: { id: string; label: string }[];
  courses: { id: string; title: string; status: string }[];
}) {
  const [enrolState, enrolAction, enrolPending] = useActionState(bulkEnrolAction, {} as FormActionState);
  const [notifyState, notifyAction, notifyPending] = useActionState(bulkNotifyAction, {} as FormActionState);
  const [importState, importAction, importPending] = useActionState(importUsersCsvAction, {} as FormActionState);

  const studentCheckboxes = (prefix: string) => (
    <fieldset className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 p-3 space-y-1">
      <legend className="px-1 text-xs font-bold text-jpdark">Select students ({students.length} shown)</legend>
      {students.length === 0 && <p className="text-xs text-jpmuted">No active students match. Try a different search.</p>}
      {students.map((s) => (
        <label key={`${prefix}-${s.id}`} className="flex min-h-[44px] items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" name="studentIds" value={s.id} className="h-4 w-4 accent-[#0B5FFF]" />
          <span>{s.label}</span>
        </label>
      ))}
    </fieldset>
  );

  return (
    <div className="space-y-6">
      <section className="card-jp border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="font-extrabold text-jpdark">Bulk enrol (max 100)</h2>
        <p className="text-xs text-jpmuted">Published / coming-soon courses only. Already-enrolled students are skipped; revoked enrolments are reactivated. Students get an in-app notification, no email. Step-up verification required.</p>
        <form action={enrolAction} className="space-y-3">
          {studentCheckboxes('enrol')}
          <div>
            <label className={labelCls} htmlFor="bulk-course">Course</label>
            <select id="bulk-course" name="courseId" required className={inputCls} defaultValue="">
              <option value="" disabled>Choose a course…</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.title} ({c.status})</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="bulk-notes">Enrolment note</label>
            <input id="bulk-notes" name="notes" maxLength={500} className={inputCls} placeholder="e.g. Cohort intake, paid offline" />
          </div>
          <Feedback state={enrolState} />
          <button type="submit" disabled={enrolPending} className={btnCls}>{enrolPending ? 'Enrolling…' : 'Enrol selected'}</button>
        </form>
      </section>

      <section className="card-jp border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="font-extrabold text-jpdark">Bulk in-app message (max 200)</h2>
        <p className="text-xs text-jpmuted">In-app only, no email. Students who turned announcement notifications off are skipped. Step-up verification required.</p>
        <form action={notifyAction} className="space-y-3">
          {studentCheckboxes('notify')}
          <div>
            <label className={labelCls} htmlFor="bulk-title">Title</label>
            <input id="bulk-title" name="title" required minLength={3} maxLength={160} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="bulk-body">Message</label>
            <textarea id="bulk-body" name="body" required minLength={10} maxLength={1000} rows={3} className={inputCls} />
          </div>
          <div>
            <label className={labelCls} htmlFor="bulk-link">In-app link (optional, must start with /)</label>
            <input id="bulk-link" name="link" maxLength={300} className={inputCls} placeholder="/student/dashboard" />
          </div>
          <Feedback state={notifyState} />
          <button type="submit" disabled={notifyPending} className={btnCls}>{notifyPending ? 'Sending…' : 'Send in-app message'}</button>
        </form>
      </section>

      <section className="card-jp border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="font-extrabold text-jpdark">CSV user import (max 100 rows)</h2>
        <p className="text-xs text-jpmuted">
          Header: <code>email,full_name,phone</code>. Always dry-run first. Invite mode emails each new student a
          Supabase sign-up invite as a <strong>student</strong> only — it can never create staff or overwrite an
          existing account. Step-up verification required to invite.
        </p>
        <form action={importAction} className="space-y-3">
          <div>
            <label className={labelCls} htmlFor="csv-text">CSV content</label>
            <textarea id="csv-text" name="csvText" required rows={6} className={`${inputCls} font-mono text-xs`} placeholder={'email,full_name,phone\nada@example.com,Ada Lovelace,+2348000000000'} />
          </div>
          <Feedback state={importState} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" name="mode" value="dry_run" disabled={importPending} className={btnGhostCls}>
              {importPending ? 'Checking…' : 'Dry run (send nothing)'}
            </button>
            <button type="submit" name="mode" value="invite" disabled={importPending} className={btnCls}>
              {importPending ? 'Inviting…' : 'Invite new students'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export function BroadcastDraftForm({ courses }: { courses: { id: string; title: string }[] }) {
  const [state, action, pending] = useActionState(saveBroadcastDraftAction, {} as FormActionState);
  return (
    <form action={action} className="space-y-3">
      <div>
        <label className={labelCls} htmlFor="bc-subject">Subject</label>
        <input id="bc-subject" name="subject" required minLength={3} maxLength={160} className={inputCls} />
      </div>
      <div>
        <label className={labelCls} htmlFor="bc-body">Body (plain text, blank line between paragraphs)</label>
        <textarea id="bc-body" name="body" required minLength={10} maxLength={10000} rows={7} className={inputCls} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="bc-segment">Segment (opted-in students only)</label>
          <select id="bc-segment" name="segmentType" className={inputCls} defaultValue="opted_in_all">
            <option value="opted_in_all">All opted-in students</option>
            <option value="course_enrolled">Opted-in students enrolled in a course</option>
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="bc-course">Course (for course segment)</label>
          <select id="bc-course" name="segmentCourseId" className={inputCls} defaultValue="">
            <option value="">—</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{c.title}</option>
            ))}
          </select>
        </div>
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className={btnCls}>{pending ? 'Saving…' : 'Save draft (sends nothing)'}</button>
    </form>
  );
}

export function BroadcastRowActions({ id }: { id: string }) {
  const [testState, testAction, testPending] = useActionState(sendBroadcastTestAction, {} as FormActionState);
  const [liveState, liveAction, livePending] = useActionState(requestBroadcastLiveSendAction, {} as FormActionState);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <form action={testAction}>
          <input type="hidden" name="id" value={id} />
          <button type="submit" disabled={testPending} className={btnGhostCls}>
            {testPending ? 'Sending test…' : 'Send test to me only'}
          </button>
        </form>
        <form action={liveAction}>
          <input type="hidden" name="id" value={id} />
          <button type="submit" disabled={livePending} className="inline-flex min-h-[44px] items-center rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-bold text-rose-700 disabled:opacity-60">
            Live send (disabled)
          </button>
        </form>
      </div>
      <Feedback state={testState} />
      <Feedback state={liveState} />
    </div>
  );
}

export function CreateAssignmentForm({ courses }: { courses: { id: string; title: string }[] }) {
  const [state, action, pending] = useActionState(createAssignmentAction, {} as FormActionState);
  return (
    <form action={action} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor="as-course">Course</label>
          <select id="as-course" name="courseId" required className={inputCls} defaultValue="">
            <option value="" disabled>Choose a course…</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{c.title}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor="as-title">Title</label>
          <input id="as-title" name="title" required minLength={3} maxLength={200} className={inputCls} />
        </div>
        <div>
          <label className={labelCls} htmlFor="as-max">Maximum marks</label>
          <input id="as-max" name="maxMarks" type="number" min={1} max={999} step={1} className={inputCls} placeholder="100" />
        </div>
        <div>
          <label className={labelCls} htmlFor="as-deadline">Deadline (optional)</label>
          <input id="as-deadline" name="deadline" type="datetime-local" className={inputCls} />
        </div>
      </div>
      <div>
        <label className={labelCls} htmlFor="as-desc">Description / instructions</label>
        <textarea id="as-desc" name="description" rows={3} maxLength={5000} className={inputCls} />
      </div>
      <label className="flex min-h-[44px] items-center gap-2 text-sm font-semibold cursor-pointer">
        <input type="checkbox" name="publish" className="h-4 w-4 accent-[#0B5FFF]" />
        <span>Publish now (needs assignments enabled in Feature Settings)</span>
      </label>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className={btnCls}>{pending ? 'Creating…' : 'Create assignment'}</button>
    </form>
  );
}

export function GradeSubmissionForm({
  submissionId, maxMarks, currentMarks, currentStatus, currentFeedback,
}: {
  submissionId: string;
  maxMarks: number | null;
  currentMarks: number | null;
  currentStatus: string;
  currentFeedback: string | null;
}) {
  const [state, action, pending] = useActionState(gradeSubmissionAction, {} as FormActionState);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="submissionId" value={submissionId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={labelCls} htmlFor={`marks-${submissionId}`}>
            Marks{maxMarks ? ` (max ${maxMarks})` : ' (max 100, no maximum set)'}
          </label>
          <input
            id={`marks-${submissionId}`} name="marks" type="number" required
            min={0} max={maxMarks ?? 100} step="0.01"
            defaultValue={currentMarks ?? ''} className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor={`gstatus-${submissionId}`}>Outcome</label>
          <select
            id={`gstatus-${submissionId}`} name="status" className={inputCls}
            defaultValue={['reviewed', 'approved', 'revision_requested'].includes(currentStatus) ? currentStatus : 'reviewed'}
          >
            <option value="reviewed">Reviewed</option>
            <option value="approved">Approved</option>
            <option value="revision_requested">Revision requested</option>
          </select>
        </div>
      </div>
      <div>
        <label className={labelCls} htmlFor={`feedback-${submissionId}`}>
          Feedback (required for revision requests and grade changes)
        </label>
        <textarea id={`feedback-${submissionId}`} name="feedback" rows={3} maxLength={5000} defaultValue={currentFeedback || ''} className={inputCls} />
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className={btnCls}>{pending ? 'Saving grade…' : 'Save grade & notify student'}</button>
    </form>
  );
}
