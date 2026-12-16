import { randomInt } from 'crypto';
import { createAdminClient } from '@/lib/supabase/server';
import { sendCertificateIssuedEmail } from '@/lib/email';

const MAX_CERT_NUMBER_RETRIES = 4;

/**
 * Provisional certificate ID supplied on insert.
 *
 * The serial is assigned by the database sequence (starting at 36,
 * continuing Jesse's manual sequence that ended at 035), so the app
 * cannot know it here. The serial is embedded in the ID only; no
 * separate S/N is printed on the certificate.
 * The BEFORE INSERT trigger in migration 20261217000001 rewrites this
 * value to the final printed/verified form
 * JP-CERT-YYYY-036-XXXXXXXX, embedding the assigned serial and keeping
 * this 8-character alphanumeric token as the unguessable suffix.
 * Apply that migration BEFORE deploying this code: code deployed
 * first would mint serial-less IDs that the migration cannot fix
 * retroactively. Migration first is safe with the old code, whose
 * insert returns the trigger-rewritten final ID.
 */
// 32 unambiguous alphanumeric characters (no I, O, 0 or 1): 5 bits per
// character, so the 8-character suffix carries 40 bits of entropy at the
// same printed length as the previous 8-character hex suffix (32 bits).
// Must stay in sync with the alphabet in migration 20261217000001.
const CERT_TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateCertificateNumber(): string {
  const year = new Date().getFullYear();
  const token = Array.from(
    { length: 8 },
    () => CERT_TOKEN_ALPHABET[randomInt(CERT_TOKEN_ALPHABET.length)],
  ).join('');
  return `JP-CERT-${year}-${token}`;
}

export function classifyCertificateUniqueError(error: {
  code?: string;
  message?: string;
  details?: string;
  constraint?: string;
}): 'certificate_number' | 'student_course' | null {
  if (error.code !== '23505') return null;
  const text = `${error.constraint || ''} ${error.message || ''} ${error.details || ''}`.toLowerCase();
  if (text.includes('certificate_number')) return 'certificate_number';
  return 'student_course';
}

export async function checkEligibility(studentId: string, courseId: string) {
  const supabase = await createAdminClient();

  // 0. Account + enrolment gate: a refunded/revoked enrolment
  // (is_active = false) or a disabled profile must not mint a fresh
  // certificate via the certificates-page backfill. An enrolment that
  // merely expired after genuine completion still qualifies.
  const [{ data: profile, error: profileError }, { data: enrolment, error: enrolmentError }] =
    await Promise.all([
      supabase.from('profiles').select('is_active').eq('id', studentId).maybeSingle(),
      supabase
        .from('enrolments')
        .select('id, is_active')
        .eq('student_id', studentId)
        .eq('course_id', courseId)
        .maybeSingle(),
    ]);
  if (profileError || enrolmentError) {
    return { eligible: false, reason: 'Could not verify certificate eligibility.' };
  }
  if (!profile || profile.is_active === false) {
    return { eligible: false, reason: 'This account is not active.' };
  }
  if (!enrolment || enrolment.is_active === false) {
    return {
      eligible: false,
      reason: 'An active enrolment is required to receive a certificate.',
    };
  }

  // 1. Check all published lessons are completed.
  // lesson_progress is UNIQUE(student_id, lesson_id); count distinct lessons.
  const { data: allLessonsRaw, error: lessonsError } = await supabase
    .from('lessons')
    .select('id, module_id')
    .eq('course_id', courseId)
    .eq('is_published', true);
  // Lessons in unpublished modules cannot be completed, so they must
  // not count toward the certificate requirement.
  const { data: publishedModules, error: modulesError } = await supabase
    .from('modules')
    .select('id')
    .eq('course_id', courseId)
    .eq('is_published', true);
  const publishedModuleIds = new Set((publishedModules || []).map((m) => m.id));
  const allLessons = (allLessonsRaw || []).filter((l) =>
    publishedModuleIds.has(l.module_id)
  );

  const { data: completedProgress, error: progressError } = await supabase
    .from('lesson_progress')
    .select('lesson_id')
    .eq('student_id', studentId)
    .eq('course_id', courseId)
    .eq('completed', true);

  if (lessonsError || modulesError || progressError) {
    return { eligible: false, reason: 'Could not verify certificate eligibility.' };
  }

  const publishedLessonIds = new Set((allLessons || []).map((l) => l.id));
  const totalLessons = publishedLessonIds.size;
  const completedLessons = new Set(
    (completedProgress || [])
      .map((p) => p.lesson_id)
      .filter((id) => publishedLessonIds.has(id))
  ).size;

  if (totalLessons === 0 || completedLessons < totalLessons) {
    return {
      eligible: false,
      reason: `You have completed ${completedLessons} of ${totalLessons} lessons.`,
    };
  }

  // 2. Check if published assessments exist for this course, and if so, whether the student passed all of them
  const { data: assessments, error: assessmentsError } = await supabase
    .from('assessments')
    .select('id')
    .eq('course_id', courseId)
    .eq('is_published', true);

  // Fail closed: a query error must not read as "no assessments to pass".
  if (assessmentsError) {
    return { eligible: false, reason: 'Could not verify certificate eligibility.' };
  }

  if (assessments && assessments.length > 0) {
    const assessmentIds = assessments.map((a) => a.id);
    const { data: passedAttempts, error: attemptsError } = await supabase
      .from('assessment_attempts')
      .select('assessment_id')
      .eq('student_id', studentId)
      .in('assessment_id', assessmentIds)
      .eq('passed', true)
      .not('submitted_at', 'is', null);

    if (attemptsError) {
      return { eligible: false, reason: 'Could not verify certificate eligibility.' };
    }

    const passedAssessmentIds = new Set(
      (passedAttempts || []).map((a) => a.assessment_id)
    );
    const passedAll = assessments.every((a) => passedAssessmentIds.has(a.id));

    if (!passedAll) {
      return {
        eligible: false,
        reason: 'You must pass the course assessment before receiving your certificate.',
      };
    }
  }

  return { eligible: true };
}

export async function issueCertificate(studentId: string, courseId: string) {
  const supabase = await createAdminClient();

  // 1. Verify feature is enabled
  const { data: settings } = await supabase
    .from('platform_settings')
    .select('certificates_enabled')
    .single();

  if (!settings?.certificates_enabled) {
    return { error: 'Certificate generation is currently disabled by administrator.' };
  }

  // 2. Check existing certificate first so a revoked certificate is never
  // reactivated automatically and an already-issued certificate stays stable.
  const { data: existing, error: existingError } = await supabase
    .from('certificates')
    .select('*')
    .eq('student_id', studentId)
    .eq('course_id', courseId)
    .maybeSingle();

  if (existingError) {
    return { error: 'Could not verify existing certificate.' };
  }

  if (existing) {
    if (existing.is_valid === false || existing.revoked_at !== null) {
      return {
        error: 'This certificate has been revoked and cannot be reissued automatically.',
      };
    }
    return { success: true, certificate: existing, alreadyIssued: true };
  }

  // 3. Check eligibility (all published lessons + all published assessments passed)
  const eligibility = await checkEligibility(studentId, courseId);
  if (!eligibility.eligible) {
    return { error: eligibility.reason };
  }

  // 4. Issue new certificate (retry once if the generated number
  // collides with an existing certificate_number).
  let certificate = null;
  let error = null;
  for (let attempt = 0; attempt < MAX_CERT_NUMBER_RETRIES; attempt++) {
    const result = await supabase
      .from('certificates')
      .insert({
        student_id: studentId,
        course_id: courseId,
        certificate_number: generateCertificateNumber(),
        is_valid: true,
        issued_at: new Date().toISOString(),
      })
      .select('*')
      .single();
    certificate = result.data;
    error = result.error;
    if (!error) break;
    if (error.code !== '23505') break;
    // Distinguish a (student, course) race from a number collision:
    // if a row for this student/course now exists, stop and let the
    // handler below classify it; otherwise regenerate and retry.
    const { data: raceCheck } = await supabase
      .from('certificates')
      .select('id')
      .eq('student_id', studentId)
      .eq('course_id', courseId)
      .maybeSingle();
    if (raceCheck) break;
  }

  if (error) {
    if (error.code === '23505') {
      const { data: raceRow } = await supabase
        .from('certificates')
        .select('*')
        .eq('student_id', studentId)
        .eq('course_id', courseId)
        .maybeSingle();
      if (raceRow && raceRow.is_valid !== false && raceRow.revoked_at === null) {
        return { success: true, certificate: raceRow, alreadyIssued: true };
      }
      if (raceRow) {
        return {
          error: 'This certificate has been revoked and cannot be reissued automatically.',
        };
      }
      return { error: 'Could not issue certificate. Please try again.' };
    }
    return { error: 'Could not issue certificate. Please try again.' };
  }
  if (!certificate) {
    return { error: 'Could not issue certificate. Please try again.' };
  }

  const { notifyUsers } = await import('@/lib/notifications');
  await notifyUsers(
    [studentId],
    {
      title: 'Certificate Issued!',
      body: `Congratulations! Your verified certificate (#${certificate.certificate_number}) is now ready.`,
      link: '/student/certificates',
    },
    { eventKey: `certificate:${certificate.id}` }
  );

  const [{ data: studentProfile }, { data: course }] = await Promise.all([
    supabase.from('profiles').select('email, full_name').eq('id', studentId).maybeSingle(),
    supabase.from('courses').select('title').eq('id', courseId).maybeSingle(),
  ]);
  // Surface the email result to the caller: a silently swallowed
  // failure left admins/students believing an email was on its way
  // when none was sent (17 Dec 2026).
  let emailSent = false;
  let emailError: string | null = null;
  if (studentProfile?.email) {
    const studentName =
      studentProfile.full_name || studentProfile.email.split('@')[0] || 'Student';
    const certEmailRes = await sendCertificateIssuedEmail(
      studentProfile.email,
      studentName,
      course?.title || 'your course',
      certificate.certificate_number,
      { userId: studentId, eventKey: `certificate:${certificate.id}` }
    );
    emailSent = certEmailRes.success;
    if (!certEmailRes.success) {
      emailError = certEmailRes.error;
      console.error('[certificates] Failed to send certificate issued email:', certEmailRes.error);
    }
  } else {
    emailError = 'No email address on the student profile.';
    console.error('[certificates] Certificate issued but student profile has no email.');
  }

  return { success: true, certificate, alreadyIssued: false, emailSent, emailError };
}

export async function revokeCertificate(certificateId: string, reason: string) {
  const supabase = await createAdminClient();

  // CAS on is_valid + row check: a concurrent revoke/reissue must not
  // silently overwrite revocation_reason/revoked_at or report success
  // for a row it did not change (PostgREST update of 0 rows is not an error).
  const { data: updated, error } = await supabase
    .from('certificates')
    .update({
      is_valid: false,
      revoked_at: new Date().toISOString(),
      revocation_reason: reason,
    })
    .eq('id', certificateId)
    .eq('is_valid', true)
    // A row with revoked_at set is already revoked (see certificateIsValid);
    // never overwrite its original revocation date/reason.
    .is('revoked_at', null)
    .select('id');

  if (error) return { error: error.message };
  if (!updated || updated.length !== 1) {
    return { error: 'This certificate is already revoked or changed concurrently.' };
  }
  return { success: true };
}
