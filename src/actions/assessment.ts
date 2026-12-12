'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import { notifyUsers } from '@/lib/notifications';
import { issueCertificate } from '@/lib/certificates';
import { sendAssessmentResult } from '@/lib/email';

// Batch 4 (12 Dec 2026, Hydrogen audit): assessment integrity.
// - IDs validated as UUIDs before any query (a malformed id previously
//   surfaced as a PostgREST 22P02 error string to the student).
// - One access gate for start/take/submit: active profile, published
//   assessment, and (for non-staff) an active, unexpired enrolment.
//   Admin/super_admin are exempt; an instructor is exempt only for
//   their own course (courses.instructor_id = caller). On submit, an
//   enrolment that expired mid-attempt still allows submission when
//   the attempt started before expiry and is within the server
//   deadline (+grace) — start/take still require unexpired enrolment.
// - startAttempt resumes an in-progress attempt instead of minting a
//   new one on every page load (which burned max_attempts), and
//   finalizes an expired in-progress attempt before starting fresh.
// - submitAssessment refuses an already-submitted attempt, enforces
//   the server-side deadline (started_at + time_limit_minutes, with a
//   60s grace for the client's auto-submit at zero), and records
//   time_taken_seconds. Grading/RPC answer-key handling unchanged:
//   get_assessment_questions returns no is_correct / explanation.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEADLINE_GRACE_MS = 60_000;

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

function deadlineFor(startedAt: string, timeLimitMinutes: number | null): Date | null {
  if (!timeLimitMinutes) return null;
  return new Date(new Date(startedAt).getTime() + timeLimitMinutes * 60_000);
}

/**
 * Shared access gate. Admin/super_admin are exempt from the enrolment
 * and published checks, as before; an instructor is exempt only when
 * they are the course's instructor. Every caller must have an active
 * profile. `attemptStartedAt` is passed only by submitAssessment: an
 * enrolment that expired after that attempt started does not block
 * submission while the attempt is within its server deadline (+grace).
 * Returns an error string or null.
 */
async function verifyAssessmentAccess(
  supabase: SupabaseClient,
  userId: string,
  assessment: {
    course_id: string;
    is_published: boolean;
    time_limit_minutes?: number | null;
  },
  options?: { attemptStartedAt?: string }
): Promise<string | null> {
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', userId)
    .single();
  if (!profile || profile.is_active !== true) {
    return 'Your account is not active. Contact the academy for help.';
  }
  if (profile.role === 'admin' || profile.role === 'super_admin') return null;

  if (profile.role === 'instructor') {
    const { data: course } = await supabase
      .from('courses')
      .select('instructor_id')
      .eq('id', assessment.course_id)
      .maybeSingle();
    if (course?.instructor_id === userId) return null;
    // Not their course: fall through to the student checks below.
  }

  if (!assessment.is_published) return 'Assessment not found';

  const { data: enrolment } = await supabase
    .from('enrolments')
    .select('id, expires_at')
    .eq('student_id', userId)
    .eq('course_id', assessment.course_id)
    .eq('is_active', true)
    .maybeSingle();
  if (!enrolment) {
    return 'An active enrolment is required to take this assessment';
  }
  if (enrolment.expires_at && new Date(enrolment.expires_at).getTime() <= Date.now()) {
    // Expired. Submit-only exception: the attempt began while the
    // enrolment was still valid and is inside its deadline (+grace).
    const startedAt = options?.attemptStartedAt;
    const deadline = startedAt
      ? deadlineFor(startedAt, assessment.time_limit_minutes ?? null)
      : null;
    const withinDeadline =
      !!startedAt && (!deadline || Date.now() <= deadline.getTime() + DEADLINE_GRACE_MS);
    const startedBeforeExpiry =
      !!startedAt &&
      new Date(startedAt).getTime() < new Date(enrolment.expires_at).getTime();
    if (!withinDeadline || !startedBeforeExpiry) {
      return 'An active enrolment is required to take this assessment';
    }
  }
  return null;
}

export async function startAttempt(assessmentId: string) {
  if (!UUID_RE.test(assessmentId)) return { error: 'Assessment not found' };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  const { data: assessment } = await supabase
    .from('assessments')
    .select('id, course_id, max_attempts, is_published, time_limit_minutes')
    .eq('id', assessmentId)
    .single();

  if (!assessment) return { error: 'Assessment not found' };

  const accessError = await verifyAssessmentAccess(supabase, user.id, assessment);
  if (accessError) return { error: accessError };

  const adminSupabase = await createAdminClient();

  // Resume an in-progress attempt (submitted_at IS NULL) rather than
  // creating a new row on every load. An expired one is finalized
  // (answers are only written at submit, so its score is 0) and the
  // student may start fresh, subject to max_attempts.
  const { data: inProgress } = await adminSupabase
    .from('assessment_attempts')
    .select('id, started_at')
    .eq('assessment_id', assessmentId)
    .eq('student_id', user.id)
    .is('submitted_at', null)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (inProgress) {
    const deadline = deadlineFor(inProgress.started_at, assessment.time_limit_minutes);
    if (!deadline || Date.now() <= deadline.getTime() + DEADLINE_GRACE_MS) {
      return {
        success: true,
        attemptId: inProgress.id,
        startedAt: inProgress.started_at,
        deadline: deadline?.toISOString() ?? null,
        resumed: true,
      };
    }
    const { error: finalizeError } = await adminSupabase
      .from('assessment_attempts')
      .update({
        score: 0,
        passed: false,
        submitted_at: new Date().toISOString(),
        time_taken_seconds: (assessment.time_limit_minutes ?? 0) * 60,
      })
      .eq('id', inProgress.id)
      .is('submitted_at', null);
    if (finalizeError) {
      // Do not fall through to the insert: the stale in-progress row
      // would trip the one-in-progress index and surface as a
      // confusing 23505/resume of an expired attempt.
      return {
        error: 'Could not close your expired attempt. Please try again or contact the academy.',
      };
    }
  }

  // Check attempt limit (all attempts, including finalized-expired).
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
  const startedAt = new Date();
  const { data: attempt, error } = await adminSupabase
    .from('assessment_attempts')
    .insert({
      assessment_id: assessmentId,
      student_id: user.id,
      started_at: startedAt.toISOString(),
    })
    .select('id, started_at')
    .single();

  if (error) {
    // 23505: the one-in-progress unique index (migration
    // 20261212000003) caught a concurrent start — resume that row.
    if (error.code === '23505') {
      const { data: existing } = await adminSupabase
        .from('assessment_attempts')
        .select('id, started_at')
        .eq('assessment_id', assessmentId)
        .eq('student_id', user.id)
        .is('submitted_at', null)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existing) {
        const deadline = deadlineFor(existing.started_at, assessment.time_limit_minutes);
        return {
          success: true,
          attemptId: existing.id,
          startedAt: existing.started_at,
          deadline: deadline?.toISOString() ?? null,
          resumed: true,
        };
      }
    }
    return { error: error.message };
  }

  const deadline = deadlineFor(attempt.started_at, assessment.time_limit_minutes);
  return {
    success: true,
    attemptId: attempt.id,
    startedAt: attempt.started_at,
    deadline: deadline?.toISOString() ?? null,
    resumed: false,
  };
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
  if (!UUID_RE.test(assessmentId)) return { error: 'Assessment not found' };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  const { data: assessment } = await supabase
    .from('assessments')
    .select('id, title, time_limit_minutes, course_id, is_published')
    .eq('id', assessmentId)
    .single();

  if (!assessment) return { error: 'Assessment not found' };

  const accessError = await verifyAssessmentAccess(supabase, user.id, assessment);
  if (accessError) return { error: accessError };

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
  if (!UUID_RE.test(attemptId) || !UUID_RE.test(assessmentId)) {
    return { error: 'Attempt not found' };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) return { error: 'Authentication required' };

  // The attempt must belong to the caller (audit H6: the old code never
  // checked this — anyone could submit answers against another
  // student's attempt id) and must not already be submitted (Batch 4:
  // re-submitting overwrote score/passed and duplicated answers).
  const { data: attempt } = await supabase
    .from('assessment_attempts')
    .select('id, student_id, assessment_id, started_at, submitted_at')
    .eq('id', attemptId)
    .single();

  if (!attempt || attempt.student_id !== user.id || attempt.assessment_id !== assessmentId) {
    return { error: 'Attempt not found' };
  }
  if (attempt.submitted_at) {
    return { error: 'This attempt has already been submitted' };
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
      title,
      course_id,
      course:courses(title),
      pass_mark,
      is_published,
      time_limit_minutes,
      questions(
        id,
        marks,
        options:question_options(id, is_correct)
      )
    `)
    .eq('id', assessmentId)
    .single();

  if (!assessment) return { error: 'Assessment not found' };

  // Same gate as start/take: active profile, published, current
  // enrolment for non-staff — except an enrolment expiring
  // mid-attempt does not block submission of an attempt that started
  // before expiry and is within its server deadline (+grace).
  const accessError = await verifyAssessmentAccess(supabase, user.id, assessment, {
    attemptStartedAt: attempt.started_at,
  });
  if (accessError) return { error: accessError };

  // Server-side deadline: started_at + time_limit_minutes (+60s grace
  // for the client's auto-submit). Past it, finalize as expired.
  const now = new Date();
  const deadline = deadlineFor(attempt.started_at, assessment.time_limit_minutes);
  if (deadline && now.getTime() > deadline.getTime() + DEADLINE_GRACE_MS) {
    await adminSupabase
      .from('assessment_attempts')
      .update({
        score: 0,
        passed: false,
        submitted_at: now.toISOString(),
        time_taken_seconds: (assessment.time_limit_minutes ?? 0) * 60,
      })
      .eq('id', attemptId)
      .is('submitted_at', null);
    return { error: 'Time expired for this assessment. The attempt has been closed.' };
  }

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
  const elapsedSeconds = Math.max(
    0,
    Math.round((now.getTime() - new Date(attempt.started_at).getTime()) / 1000)
  );
  const timeTakenSeconds = assessment.time_limit_minutes
    ? Math.min(elapsedSeconds, assessment.time_limit_minutes * 60)
    : elapsedSeconds;

  // Update attempt record with the ADMIN client: students have no
  // UPDATE policy on assessment_attempts (security fix, 11 Dec 2026 —
  // the old user-scoped update let a student set any score/passed).
  // The submitted_at IS NULL guard makes a concurrent double-submit
  // update zero rows instead of overwriting the first result.
  const { data: updated } = await adminSupabase
    .from('assessment_attempts')
    .update({
      score: Math.round(scorePercentage),
      passed,
      submitted_at: now.toISOString(),
      time_taken_seconds: timeTakenSeconds,
    })
    .eq('id', attemptId)
    .is('submitted_at', null)
    .select('id');

  if (!updated || updated.length === 0) {
    return { error: 'This attempt has already been submitted' };
  }

  const { data: studentProfile } = await adminSupabase
    .from('profiles')
    .select('email, full_name')
    .eq('id', user.id)
    .maybeSingle();
  const recipientEmail = studentProfile?.email || user.email;
  const recipientName =
    studentProfile?.full_name ||
    (user.user_metadata?.full_name as string | undefined) ||
    recipientEmail?.split('@')[0] ||
    'Student';
  const courseTitle =
    (assessment.course as unknown as { title?: string } | null)?.title ||
    assessment.title ||
    'Course Assessment';
  if (recipientEmail) {
    const resultEmailRes = await sendAssessmentResult(
      recipientEmail,
      recipientName,
      courseTitle,
      Math.round(scorePercentage),
      passed,
      {
        userId: user.id,
        eventKey: `assessment:${attemptId}`,
        assessmentTitle: assessment.title || undefined,
        resultsPath: `/student/assessments/${assessmentId}/results?attemptId=${attemptId}`,
      }
    );
    if (!resultEmailRes.success) {
      console.error('[assessment] Failed to send assessment result email:', resultEmailRes.error);
    }
  }

  // If passed, record notification via the admin client (the
  // user-scoped insert is rejected by the notifications RLS policy —
  // plan B3.13 — so the old code never actually created it).
  if (passed) {
    await notifyUsers([user.id], {
      title: 'Assessment Passed!',
      body: `Congratulations! You scored ${Math.round(scorePercentage)}% and passed your assessment.`,
      link: `/student/assessments/${assessmentId}/results?attemptId=${attemptId}`,
    });
    // Batch 5: passing the final assessment may complete the course —
    // issueCertificate re-checks full eligibility (all published
    // lessons + all published assessments) and no-ops if not eligible
    // or already issued/revoked.
    await issueCertificate(user.id, assessment.course_id);
  }

  revalidatePath(`/student/assessments/${assessmentId}`);
  revalidatePath('/student/assessments');
  revalidatePath('/student/dashboard');
  revalidatePath('/student/certificates');

  return { success: true, score: scorePercentage, passed };
}
