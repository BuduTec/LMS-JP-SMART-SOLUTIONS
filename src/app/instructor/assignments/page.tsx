import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { CreateAssignmentForm, GradeSubmissionForm } from '@/components/admin/Item5Forms';
import { isUuid } from '@/lib/item5-validation';
import { sanitizeHref } from '@/lib/format';

/**
 * Instructor grading queue, scoped to the instructor's own courses.
 * Admins/super_admins see all courses here too, but their main queue is
 * /admin/assignments. The grade/create server actions re-check ownership,
 * so this page filter is presentation, not the security boundary.
 */
export default async function InstructorAssignmentsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; status?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/login?redirect=/instructor/assignments');
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .maybeSingle();
  if (!profile || profile.is_active === false || !['instructor', 'admin', 'super_admin'].includes(profile.role)) {
    redirect('/student/dashboard');
  }

  let courses: { id: string; title: string }[] = [];
  let assignments: any[] = [];
  let submissions: any[] = [];
  let selected: any = null;
  let truncated = false;
  const names: Record<string, string> = {};
  const assignmentById: Record<string, any> = {};
  const courseById: Record<string, string> = {};

  try {
    const admin = await createAdminClient();
    let courseQuery = admin.from('courses').select('id, title').order('title');
    if (profile.role === 'instructor') courseQuery = courseQuery.eq('instructor_id', user.id);
    const { data: courseRows } = await courseQuery;
    courses = (courseRows || []).map((c: any) => ({ id: c.id, title: c.title }));
    for (const c of courses) courseById[c.id] = c.title;
    const courseIds = courses.map((c) => c.id);

    if (courseIds.length > 0) {
      const { data: assignmentRows } = await admin
        .from('assignments')
        .select('id, course_id, title, max_marks, deadline, is_published, created_at')
        .in('course_id', courseIds)
        .order('created_at', { ascending: false })
        .limit(201);
      if ((assignmentRows || []).length > 200) truncated = true;
      assignments = (assignmentRows || []).slice(0, 200);
      for (const a of assignments) assignmentById[a.id] = a;

      const assignmentIds = assignments.map((a: any) => a.id);
      if (assignmentIds.length > 0) {
        let subQuery = admin
          .from('assignment_submissions')
          .select('id, assignment_id, student_id, file_url, notes, status, marks_awarded, feedback, submitted_at, reviewed_at')
          .in('assignment_id', assignmentIds)
          .order('submitted_at', { ascending: false })
          .limit(101);
        if (params.status && ['submitted', 'reviewed', 'approved', 'revision_requested'].includes(params.status)) {
          subQuery = subQuery.eq('status', params.status);
        }
        const { data: subRows } = await subQuery;
        if ((subRows || []).length > 100) truncated = true;
        submissions = (subRows || []).slice(0, 100);
      }
    }

    const studentIds = [...new Set(submissions.map((s: any) => s.student_id))];
    if (studentIds.length > 0) {
      const { data: profiles } = await admin.from('profiles').select('id, full_name, email').in('id', studentIds);
      for (const p of profiles || []) names[p.id] = p.full_name || p.email || p.id;
    }

    if (params.id && isUuid(params.id)) {
      const candidate = submissions.find((s: any) => s.id === params.id);
      if (candidate) {
        selected = candidate;
      } else {
        // Older than the 100-row queue window: fetch directly, but only
        // open it if its assignment's course is in this caller's scope
        // (own courses for instructors). The grade action re-checks too.
        const { data: direct } = await admin
          .from('assignment_submissions')
          .select('id, assignment_id, student_id, file_url, notes, status, marks_awarded, feedback, submitted_at, reviewed_at')
          .eq('id', params.id)
          .maybeSingle();
        if (direct) {
          let assignment = assignmentById[direct.assignment_id];
          if (!assignment) {
            const { data: a } = await admin
              .from('assignments')
              .select('id, course_id, title, max_marks, deadline, is_published, created_at')
              .eq('id', direct.assignment_id)
              .maybeSingle();
            assignment = a;
          }
          if (assignment && courseIds.includes(assignment.course_id)) {
            assignmentById[assignment.id] = assignment;
            selected = direct;
            if (!names[direct.student_id]) {
              const { data: profile } = await admin.from('profiles').select('id, full_name, email').eq('id', direct.student_id).maybeSingle();
              if (profile) names[profile.id] = profile.full_name || profile.email || profile.id;
            }
          }
        }
      }
    }
  } catch (err) {
    console.error('[instructor/assignments] load failed:', err instanceof Error ? err.message : err);
  }

  const selectedAssignment = selected ? assignmentById[selected.assignment_id] : null;
  const selectedFile = selected ? sanitizeHref(selected.file_url) : null;

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">Assignments &amp; Grading</h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          {profile.role === 'instructor'
            ? 'Your courses only. Create assignments and grade submissions; students are notified in-app.'
            : 'All courses (admin view). Main queue: /admin/assignments.'}
        </p>
      </div>

      {truncated && (
        <p className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
          Showing the most recent assignments/submissions only (200 / 100). Older submissions can still be opened
          by direct link and graded; ask an admin for the full queue if you need older items listed.
        </p>
      )}

      {courses.length === 0 ? (
        <div className="card-jp p-12 text-center border border-dashed border-slate-200 bg-white">
          <p className="text-sm font-bold text-jpdark">No courses assigned to you yet</p>
          <p className="text-xs text-jpmuted mt-1">Ask an admin to assign you as course instructor first.</p>
        </div>
      ) : (
        <section className="card-jp border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="font-extrabold text-jpdark">Create assignment</h2>
          <CreateAssignmentForm courses={courses} />
        </section>
      )}

      {selected && selectedAssignment && (
        <section className="card-jp border-2 border-blue-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="font-extrabold text-jpdark">
              {selectedAssignment.title} — {names[selected.student_id] || selected.student_id}
            </h2>
            <p className="text-xs text-jpmuted mt-1">
              {courseById[selectedAssignment.course_id] || ''} · Submitted {new Date(selected.submitted_at).toLocaleString()} · Status: {selected.status.replace('_', ' ')}
            </p>
          </div>
          {selected.notes && <p className="text-sm whitespace-pre-wrap rounded-xl bg-slate-50 p-4">{selected.notes}</p>}
          {selectedFile ? (
            <p className="text-sm">
              Submission file:{' '}
              <a href={selectedFile} target="_blank" rel="noreferrer" className="font-bold text-jpblue hover:underline">Open file</a>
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
          <p className="text-sm font-bold text-jpdark">No submissions yet</p>
          <p className="text-xs text-jpmuted mt-1">Submissions for your assignments will appear here for grading.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {submissions.map((s: any) => {
            const a = assignmentById[s.assignment_id];
            return (
              <Link
                key={s.id}
                href={`/instructor/assignments?id=${s.id}`}
                className={`block card-jp p-5 border bg-white hover:border-blue-300 ${s.status === 'submitted' ? 'border-blue-300' : 'border-slate-200'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-sm text-jpdark">{a?.title || 'Assignment'} — {names[s.student_id] || s.student_id}</span>
                  <span className="text-[11px] font-bold uppercase tracking-wide text-jpblue">{s.status.replace('_', ' ')}</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-2">
                  Submitted {new Date(s.submitted_at).toLocaleString()}
                  {s.marks_awarded != null ? ` · Marks: ${s.marks_awarded}${a?.max_marks ? `/${a.max_marks}` : ''}` : ''}
                </p>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
