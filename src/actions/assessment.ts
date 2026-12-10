'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { notifyUsers } from '@/lib/notifications';
import { notExpiredFilter } from '@/lib/enrolments';

export async function startAttempt(assessmentId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  // Fetch assessment
  const { data: assessment } = await supabase
    .from('assessments')
    .select('id, course_id, max_attempts')
    .eq('id', assessmentId)
    .single();

  if (!assessment) return { error: 'Assessment not found' };

  // Enrolment gate (security fix, 11 Dec 2026): only a student with a
  // current enrolment in the course may start an attempt. Without this,
  // an expired (or never-enrolled) student could take the assessment and
  // satisfy the certificate assessment check. Staff are exempt, as in the
  // video token route.
  const { data: attemptProfile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  const attemptIsStaff =
    attemptProfile?.role === 'admin' ||
    attemptProfile?.role === 'super_admin' ||
    attemptProfile?.role === 'instructor';
  if (!attemptIsStaff) {
    const { data: enrolment } = await supabase
      .from('enrolments')
      .select('id')
      .eq('student_id', user.id)
      .eq('course_id', assessment.course_id)
      .eq('is_active', true)
      .or(notExpiredFilter())
      .maybeSingle();
    if (!enrolment) {
      return { error: 'An active enrolment is required to take this assessment' };
    }
  }

  // Check attempt limit
  if (assessment.max_attempts) {
    const { count } = await supabase
      .from('assessment_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('assessment_id', assessmentId)
      .eq('student_id', user.id);

    if (count && count >= assessment.max_attempts) {
      return { error: 'Maximum allowed attempts reached for this assessment' };
    }
  }

  // Create new attempt. Written with the ADMIN client: students have no
  // INSERT policy on assessment_attempts (security fix, 11 Dec 2026 —
  // the old user-scoped insert let a student write any score/passed).
  // Ownership is set here, server-side, from the session — never from
  // the caller.
  const adminSupabase = await createAdminClient();
  const { data: attempt, error } = await adminSupabase
    .from('assessment_attempts')
    .insert({
      assessment_id: assessmentId,
      student_id: user.id,
      started_at: new Date().toISOString(),
    })
    .select('id')
    .single();

  if (error) return { error: error.message };

  return { success: true, attemptId: attempt.id };
}

/**
 * Assessment-taking payload (Academy 2.0 Phase 3, H4 step 1).
 *
 * Questions + options come from the SECURITY DEFINER function
 * `get_assessment_questions()`, which returns NO `is_correct` and NO
 * explanation — the enrolled-student read policy on `question_options`
 * (`options_enrolled_read`) leaks `is_correct`, so the take UI must
 * never read that table directly. The function also enforces
 * admin/enrolled/instructor access server-side. The client receives
 * only what it may see; grading stays server-side in submitAssessment.
 *
 * (This also replaces the old `/api/assessments/[id]` fetch — no such
 * route exists in the repo, so the take page previously loaded no
 * questions at all.)
 */
export async function getAssessmentForTaking(assessmentId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  const { data: assessment } = await supabase
    .from('assessments')
    .select('id, title, time_limit_minutes')
    .eq('id', assessmentId)
    .single();

  if (!assessment) return { error: 'Assessment not found' };

  const { data: questions, error } = await supabase.rpc('get_assessment_questions', {
    p_assessment_id: assessmentId,
  });

  if (error) return { error: error.message || 'Could not load the assessment questions.' };

  // Normalise the rpc rows to the shape the take UI already renders.
  const normalised = (questions || []).map((q: any) => ({
    id: q.question_id,
    question_text: q.question_text,
    question_type: q.question_type,
    marks: q.marks,
    sort_order: q.sort_order,
    options: (q.options || []).map((o: any) => ({ id: o.id, option_text: o.option_text })),
  }));

  return {
    success: true,
    assessment: { title: assessment.title, time_limit_minutes: assessment.time_limit_minutes },
    questions: normalised,
  };
}

export async function submitAssessment(
  attemptId: string,
  assessmentId: string,
  answers: Record<string, string[]>
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  // The attempt must belong to the caller (audit H6: the old code never
  // checked this — anyone could submit answers against another
  // student's attempt id).
  const { data: attempt } = await supabase
    .from('assessment_attempts')
    .select('id, student_id, assessment_id')
    .eq('id', attemptId)
    .single();

  if (!attempt || attempt.student_id !== user.id || attempt.assessment_id !== assessmentId) {
    return { error: 'Attempt not found' };
  }

  // Grading reads `is_correct` through the ADMIN client. The
  // user-scoped read of question_options is the H4 leak: once
  // `options_enrolled_read` is dropped (step 2, after this code is
  // live in production) the user-scoped grading read would fail, so
  // grading must not depend on it. Grading stays server-side only —
  // `is_correct` is never returned to the client.
  const adminSupabase = await createAdminClient();
  const { data: assessment } = await adminSupabase
    .from('assessments')
    .select(`
      id,
      course_id,
      pass_mark,
      questions(
        id,
        marks,
        options:question_options(id, is_correct)
      )
    `)
    .eq('id', assessmentId)
    .single();

  if (!assessment) return { error: 'Assessment not found' };

  let totalMarks = 0;
  let earnedMarks = 0;
  const questions = assessment.questions || [];

  for (const q of questions) {
    totalMarks += q.marks || 1;
    const selected = answers[q.id] || [];
    const correctOptionIds = (q.options || [])
      .filter((opt: any) => opt.is_correct)
      .map((opt: any) => opt.id);

    // Exact match comparison for options
    const isCorrect =
      correctOptionIds.length === selected.length &&
      correctOptionIds.every((id: string) => selected.includes(id));

    const marksAwarded = isCorrect ? q.marks || 1 : 0;
    earnedMarks += marksAwarded;

    // Record answer with the ADMIN client: students have no INSERT
    // policy on attempt_answers (security fix, 11 Dec 2026).
    await adminSupabase.from('attempt_answers').insert({
      attempt_id: attemptId,
      question_id: q.id,
      selected_option_ids: selected,
      is_correct: isCorrect,
      marks_awarded: marksAwarded,
    });
  }

  const scorePercentage = totalMarks > 0 ? (earnedMarks / totalMarks) * 100 : 0;
  const passed = scorePercentage >= assessment.pass_mark;

  // Update attempt record with the ADMIN client: students have no
  // UPDATE policy on assessment_attempts (security fix, 11 Dec 2026 —
  // the old user-scoped update let a student set any score/passed).
  await adminSupabase
    .from('assessment_attempts')
    .update({
      score: Math.round(scorePercentage),
      passed,
      submitted_at: new Date().toISOString(),
    })
    .eq('id', attemptId);

  // If passed, record notification via the admin client (the
  // user-scoped insert is rejected by the notifications RLS policy —
  // plan B3.13 — so the old code never actually created it).
  if (passed) {
    await notifyUsers([user.id], {
      title: 'Assessment Passed!',
      body: `Congratulations! You scored ${Math.round(scorePercentage)}% and passed your assessment.`,
      link: `/student/assessments/${assessmentId}/results?attemptId=${attemptId}`,
    });
  }

  revalidatePath(`/student/assessments/${assessmentId}`);
  revalidatePath('/student/assessments');
  revalidatePath('/student/dashboard');

  return { success: true, score: scorePercentage, passed };
}
