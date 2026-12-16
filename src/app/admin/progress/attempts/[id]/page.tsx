import React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { formatDate } from '@/lib/utils';
import {
  attemptOutcome,
  isPrivilegedAdminRole,
  isValidUuid,
} from '@/lib/admin-ops-validation';
import { AttemptResetButton } from '@/components/admin/AttemptResetButton';
import { ArrowLeft, CheckCircle2, XCircle } from 'lucide-react';

interface AdminAttemptDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminAttemptDetailPage({
  params,
}: AdminAttemptDetailPageProps) {
  const { id } = await params;
  if (!isValidUuid(id)) notFound();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?redirect=/admin/progress/attempts/${id}`);

  const { data: callerProfile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();
  if (
    !callerProfile ||
    callerProfile.is_active === false ||
    !isPrivilegedAdminRole(callerProfile.role)
  ) {
    redirect('/student/dashboard');
  }

  const adminSupabase = await createAdminClient();
  const { data: attempt, error: attemptError } = await adminSupabase
    .from('assessment_attempts')
    .select(
      `
      id, assessment_id, student_id, score, passed, started_at, submitted_at, time_taken_seconds,
      student:profiles(id, full_name, email),
      assessment:assessments(id, title, pass_mark, course:courses(id, title))
    `
    )
    .eq('id', id)
    .maybeSingle();

  if (attemptError) throw new Error('Could not load this assessment attempt.');
  if (!attempt) notFound();

  // Page through questions/answers: a single PostgREST response is capped
  // (default 1000 rows), which would silently drop breakdown rows.
  const questions: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data: batch, error: questionsError } = await adminSupabase
      .from('questions')
      .select(
        'id, question_text, question_type, explanation, marks, sort_order, options:question_options(id, option_text, is_correct, sort_order)'
      )
      .eq('assessment_id', attempt.assessment_id)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + 999);
    if (questionsError) throw new Error('Could not load attempt questions.');
    questions.push(...(batch || []));
    if (!batch || batch.length < 1000) break;
  }
  const answers: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data: batch, error: answersError } = await adminSupabase
      .from('attempt_answers')
      .select('id, question_id, selected_option_ids, is_correct, marks_awarded')
      .eq('attempt_id', attempt.id)
      // Deterministic if duplicate answer rows exist (no unique constraint
      // on (attempt_id, question_id) in the migrations).
      .order('id', { ascending: true })
      .range(offset, offset + 999);
    if (answersError) throw new Error('Could not load attempt answers.');
    answers.push(...(batch || []));
    if (!batch || batch.length < 1000) break;
  }

  const answerByQuestion = new Map<string, any>();
  for (const ans of answers) {
    answerByQuestion.set(ans.question_id, ans);
  }

  const student = attempt.student as unknown as {
    id: string;
    full_name: string | null;
    email: string;
  } | null;
  const assessment = attempt.assessment as unknown as {
    id: string;
    title: string;
    pass_mark: number;
    course: { id: string; title: string } | null;
  } | null;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/admin/progress"
          className="text-xs font-bold text-jpblue inline-flex min-h-[44px] items-center gap-1 hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Back to Progress &amp; Gradebook</span>
        </Link>
        {student?.id && (
          <Link
            href={`/admin/students/${student.id}`}
            className="inline-flex min-h-[44px] items-center text-xs font-semibold text-jpblue hover:underline"
          >
            Open Student Profile →
          </Link>
        )}
      </div>

      {/* Summary */}
      <div className="card-jp border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-extrabold text-jpdark">
              {assessment?.title || 'Assessment Attempt Review'}
            </h1>
            <p className="text-xs text-jpmuted mt-1 break-words">
              {assessment?.course?.title || 'Course'} · Student:{' '}
              <span className="font-semibold text-jpdark">
                {student?.full_name || student?.email || 'Student'}
              </span>{' '}
              ({student?.email})
            </p>
          </div>
          <AttemptResetButton attemptId={attempt.id} label="Delete / Reset Attempt" />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
          <div>
            <div className="text-jpmuted">Score</div>
            <div className="font-extrabold text-base text-jpdark">
              {attempt.score !== null ? `${attempt.score}%` : 'Pending'}
            </div>
          </div>
          <div>
            <div className="text-jpmuted">Pass Mark</div>
            <div className="font-bold text-jpdark">{assessment?.pass_mark ?? 0}%</div>
          </div>
          <div>
            <div className="text-jpmuted">Status</div>
            <div className="font-bold">
{attemptOutcome(attempt)}
            </div>
          </div>
          <div>
            <div className="text-jpmuted">Submitted</div>
            <div className="font-semibold text-jpdark">
              {attempt.submitted_at ? formatDate(attempt.submitted_at) : 'Not submitted'}
            </div>
          </div>
        </div>
      </div>

      {/* Question Breakdown */}
      <p className="text-[11px] text-jpmuted">
        Questions and correct answers below are the current assessment version; if a question was
        edited or deleted after this attempt, its breakdown may not match the recorded score.
      </p>
      {questions.length === 0 && (
        <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
          No questions are currently recorded for this assessment, so no answer breakdown is
          available.
        </div>
      )}
      <div className="space-y-4">
        {questions.map((q: any, idx: number) => {
          const ans = answerByQuestion.get(q.id);
          const selectedSet = new Set<string>(ans?.selected_option_ids || []);
          const options = [...(q.options || [])].sort(
            (a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0)
          );

          return (
            <div key={q.id} className="card-jp border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="font-bold text-sm text-jpdark min-w-0 break-words">
                  Q{idx + 1}. {q.question_text}
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                    !ans
                      ? 'bg-slate-100 text-slate-600'
                      : ans.is_correct
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {ans?.is_correct ? (
                    <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                  ) : ans ? (
                    <XCircle aria-hidden="true" className="h-3 w-3" />
                  ) : null}
                  {ans
                    ? `${ans.marks_awarded ?? 0} / ${q.marks} marks`
                    : 'No answer recorded'}
                </span>
              </div>

              <div className="space-y-1.5">
                {options.map((opt: any) => {
                  const chosen = selectedSet.has(opt.id);
                  return (
                    <div
                      key={opt.id}
                      className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
                        chosen && opt.is_correct
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold'
                          : chosen && !opt.is_correct
                            ? 'border-rose-300 bg-rose-50 text-rose-900 font-semibold'
                            : opt.is_correct
                              ? 'border-emerald-200 bg-emerald-50/40 text-emerald-800'
                              : 'border-slate-200 bg-slate-50/50 text-slate-600'
                      }`}
                    >
                      <span className="min-w-0 break-words">{opt.option_text}</span>
                      <span className="text-[10px] font-bold uppercase shrink-0 text-right">
                        {chosen ? 'Selected' : ''}
                        {chosen && opt.is_correct ? ' · ' : ''}
                        {opt.is_correct ? 'Correct Answer' : ''}
                      </span>
                    </div>
                  );
                })}
              </div>

              {q.explanation && (
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600">
                  <span className="font-bold text-jpdark">Explanation: </span>
                  {q.explanation}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
