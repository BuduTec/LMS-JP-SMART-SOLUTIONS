import React from 'react';
import Link from 'next/link';
import { createAdminClient } from '@/lib/supabase/server';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { CreateAssignmentForm, GradeSubmissionForm } from '@/components/admin/Item5Forms';
import { isUuid } from '@/lib/item5-validation';
import { sanitizeHref } from '@/lib/format';

const PAGE_SIZE = 20;
const STATUSES = ['submitted', 'reviewed', 'approved', 'revision_requested'];

export default async function AdminAssignmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string; id?: string }>;
}) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const from = (pageNum - 1) * PAGE_SIZE;
  const statusFilter = params.status && STATUSES.includes(params.status) ? params.status : '';

  let submissions: any[] = [];
  let total = 0;
  let assignments: any[] = [];
  let courses: { id: string; title: string }[] = [];
  let assignmentsEnabled = false;
  let assignmentsTruncated = false;
  let selected: any = null;
  const names: Record<string, string> = {};
  const assignmentById: Record<string, any> = {};
  const courseById: Record<string, string> = {};

  try {
    const admin = await createAdminClient();
    let query = admin
      .from('assignment_submissions')
      .select('id, assignment_id, student_id, file_url, notes, status, marks_awarded, feedback, submitted_at, reviewed_at', { count: 'exact' })
      .order('submitted_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (statusFilter) query = query.eq('status', statusFilter);
    const [{ data: subRows, count }, { data: assignmentRows }, { data: courseRows }, { data: settings }] =
      await Promise.all([
        query,
        admin.from('assignments').select('id, course_id, title, max_marks, deadline, is_published, created_at').order('created_at', { ascending: false }).limit(201),
        admin.from('courses').select('id, title').order('title'),
        admin.from('platform_settings').select('assignments_enabled').eq('id', 1).maybeSingle(),
      ]);
    submissions = subRows || [];
    total = count ?? submissions.length;
    assignmentsTruncated = (assignmentRows || []).length > 200;
    assignments = (assignmentRows || []).slice(0, 200);
    courses = (courseRows || []).map((c: any) => ({ id: c.id, title: c.title }));
    assignmentsEnabled = settings?.assignments_enabled === true;
    for (const a of assignments) assignmentById[a.id] = a;
    for (const c of courses) courseById[c.id] = c.title;

    // Queue rows may reference assignments older than the 200-row list:
    // fetch those by id so titles/max marks are never silently generic.
    const missingAssignmentIds = [...new Set(submissions.map((s: any) => s.assignment_id).filter((id: string) => !assignmentById[id]))];
    if (missingAssignmentIds.length > 0) {
      const { data: extraAssignments } = await admin
        .from('assignments')
        .select('id, course_id, title, max_marks, deadline, is_published, created_at')
        .in('id', missingAssignmentIds);
      for (const a of extraAssignments || []) assignmentById[a.id] = a;
    }
    const studentIds = [...new Set(submissions.map((s: any) => s.student_id))];
    if (studentIds.length > 0) {
      const { data: profiles } = await admin.from('profiles').select('id, full_name, email').in('id', studentIds);
      for (const p of profiles || []) names[p.id] = p.full_name || p.email || p.id;
    }

    if (params.id && isUuid(params.id)) {
      const { data } = await admin
        .from('assignment_submissions')
        .select('id, assignment_id, student_id, file_url, notes, status, marks_awarded, feedback, submitted_at, reviewed_at')
        .eq('id', params.id)
        .maybeSingle();
      if (data) {
        selected = data;
        if (!names[data.student_id]) {
          const { data: profile } = await admin.from('profiles').select('id, full_name, email').eq('id', data.student_id).maybeSingle();
          if (profile) names[profile.id] = profile.full_name || profile.email || profile.id;
        }
        if (!assignmentById[data.assignment_id]) {
          const { data: a } = await admin.from('assignments').select('id, course_id, title, max_marks, deadline, is_published').eq('id', data.assignment_id).maybeSingle();
          if (a) assignmentById[a.id] = a;
        }
      }
    }
  } catch (err) {
    console.error('[admin/assignments] load failed:', err instanceof Error ? err.message : err);
  }

  const selectedAssignment = selected ? assignmentById[selected.assignment_id] : null;
  const selectedFile = selected ? sanitizeHref(selected.file_url) : null;

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Assignments &amp; Grading</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Grading queue for assignment submissions. Instructors grade only their own courses (enforced in the
          server action and RLS). Students are notified in-app when graded.
        </p>
      </div>

      {!assignmentsEnabled && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">
          Assignments are currently <strong>disabled</strong> in Feature Settings. You can create drafts and grade
          existing submissions, but publishing needs a Super Admin to enable assignments first. There is also no
          student submission screen yet — submissions only exist if created another way.
        </p>
      )}

      <section className="card-jp border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="font-extrabold text-jpdark">Create assignment</h2>
        <CreateAssignmentForm courses={courses} />
        {assignmentsTruncated && (
          <p className="text-xs text-amber-700">Showing the 200 most recent assignments in this list; the grading queue below is complete and paginated.</p>
        )}
        {assignments.length > 0 && (
          <ul className="text-xs text-jpmuted space-y-1 pt-2">
            {assignments.slice(0, 10).map((a: any) => (
              <li key={a.id}>
                {a.title} — {courseById[a.course_id] || 'Course'} · {a.is_published ? 'Published' : 'Draft'}
                {a.max_marks ? ` · Max ${a.max_marks}` : ''}
                {a.deadline ? ` · Due ${new Date(a.deadline).toLocaleString()}` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <form method="get" className="flex flex-wrap gap-2">
        <select name="status" defaultValue={statusFilter} className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm min-h-[44px] bg-white">
          <option value="">All submission statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{s.replace('_', ' ')}</option>
          ))}
        </select>
        <button type="submit" className="min-h-[44px] rounded-xl bg-jpblue px-4 py-2 text-sm font-bold text-white">Filter</button>
      </form>

      {selected && selectedAssignment && (
        <section className="card-jp border-2 border-blue-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="font-extrabold text-jpdark">
              {selectedAssignment.title} — {names[selected.student_id] || selected.student_id}
            </h2>
            <p className="text-xs text-jpmuted mt-1">
              {courseById[selectedAssignment.course_id] || ''} · Submitted {new Date(selected.submitted_at).toLocaleString()} · Status: {selected.status.replace('_', ' ')}
              {selected.marks_awarded != null ? ` · Current marks: ${selected.marks_awarded}` : ''}
            </p>
          </div>
          {selected.notes && <p className="text-sm whitespace-pre-wrap rounded-xl bg-slate-50 p-4">{selected.notes}</p>}
          {selectedFile ? (
            <p className="text-sm">
              Submission file:{' '}
              <a href={selectedFile} target="_blank" rel="noreferrer" className="font-bold text-jpblue hover:underline">
                Open file
              </a>
            </p>
          ) : (
            <p className="text-xs text-jpmuted">No submission file link.</p>
          )}
          <GradeSubmissionForm
            submissionId={selected.id}
            maxMarks={selectedAssignment.max_marks}
            currentMarks={selected.marks_awarded}
            currentStatus={selected.status}
            currentFeedback={selected.feedback}
          />
        </section>
      )}

      {submissions.length === 0 ? (
        <div className="card-jp p-12 text-center border border-dashed border-slate-200 bg-white">
          <p className="text-sm font-bold text-jpdark">No submissions{statusFilter ? ' with this status' : ' yet'}</p>
          <p className="text-xs text-jpmuted mt-1">Submissions will appear here for grading, newest first.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {submissions.map((s: any) => {
            const a = assignmentById[s.assignment_id];
            return (
              <Link
                key={s.id}
                href={`/admin/assignments?id=${s.id}`}
                className={`block card-jp p-5 border bg-white hover:border-blue-300 ${s.status === 'submitted' ? 'border-blue-300' : 'border-slate-200'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-sm text-jpdark">
                    {a?.title || 'Assignment'} — {names[s.student_id] || s.student_id}
                  </span>
                  <span className="text-[11px] font-bold uppercase tracking-wide text-jpblue">{s.status.replace('_', ' ')}</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-2">
                  {a ? `${courseById[a.course_id] || ''} · ` : ''}Submitted {new Date(s.submitted_at).toLocaleString()}
                  {s.marks_awarded != null ? ` · Marks: ${s.marks_awarded}${a?.max_marks ? `/${a.max_marks}` : ''}` : ''}
                </p>
              </Link>
            );
          })}
        </div>
      )}

      <Pagination currentPage={pageNum} totalItems={total} pageSize={PAGE_SIZE} basePath="/admin/assignments" extraParams={{ status: statusFilter || undefined }} />
    </div>
  );
}
