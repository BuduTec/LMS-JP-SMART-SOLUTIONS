import React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/server';
import { getCurrentAdmin } from '@/lib/current-admin';
import { formatCurrency, formatDate } from '@/lib/utils';
import {
  attemptOutcome,
  certificateIsValid,
  isPrivilegedAdminRole,
  isValidUuid,
} from '@/lib/admin-ops-validation';
import {
  EditStudentProfileForm,
  StudentAccountQuickActions,
} from '@/components/admin/StudentEditControls';
import { AttemptResetButton } from '@/components/admin/AttemptResetButton';
import { PaymentRowActions } from '@/components/admin/PaymentActions';
import { isTestPayment } from '@/lib/payments';
import { CertificateRowActions } from '@/components/admin/CertificateActions';
import { resolveEmailVerified } from '@/lib/email-verification';
import { ArrowLeft, ExternalLink } from 'lucide-react';

interface AdminStudentDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminStudentDetailPage({
  params,
}: AdminStudentDetailPageProps) {
  const { id } = await params;
  if (!isValidUuid(id)) notFound();

  const { user, profile: callerProfile } = await getCurrentAdmin();
  if (!user) redirect(`/login?redirect=/admin/students/${id}`);
  if (
    !callerProfile ||
    callerProfile.is_active === false ||
    !isPrivilegedAdminRole(callerProfile.role)
  ) {
    redirect('/student/dashboard');
  }

  const adminSupabase = await createAdminClient();
  const [
    { data: student, error: studentError },
    { data: enrolments, count: enrolmentsCount, error: enrolmentsError },
    { data: completions, error: completionsError },
    { data: attempts, count: attemptsCount, error: attemptsError },
    { data: payments, count: paymentsCount, error: paymentsError },
    { data: certificates, count: certificatesCount, error: certificatesError },
  ] = await Promise.all([
    adminSupabase
      .from('profiles')
      .select('id, email, full_name, phone, bio, role, is_active, email_verified, created_at')
      .eq('id', id)
      .maybeSingle(),
    adminSupabase
      .from('enrolments')
      .select(
        'id, course_id, is_active, enrolled_at, expires_at, notes, course:courses(id, title, slug)',
        { count: 'exact' }
      )
      .eq('student_id', id)
      .order('enrolled_at', { ascending: false }),
    adminSupabase
      .from('course_completions')
      .select('course_id, completed_at, score')
      .eq('student_id', id),
    adminSupabase
      .from('assessment_attempts')
      .select(
        'id, assessment_id, score, passed, started_at, submitted_at, time_taken_seconds, assessment:assessments(id, title, pass_mark, course:courses(title))',
        { count: 'exact' }
      )
      .eq('student_id', id)
      .order('started_at', { ascending: false }),
    adminSupabase
      .from('payments')
      .select(
        'id, payment_reference, amount, currency, status, discount_code, metadata, is_test, created_at, course:courses(title)',
        { count: 'exact' }
      )
      .eq('student_id', id)
      .order('created_at', { ascending: false }),
    adminSupabase
      .from('certificates')
      .select(
        'id, course_id, certificate_number, issued_at, revoked_at, revocation_reason, is_valid, course:courses(title)',
        { count: 'exact' }
      )
      .eq('student_id', id)
      .order('issued_at', { ascending: false }),
  ]);

  if (
    studentError ||
    enrolmentsError ||
    completionsError ||
    attemptsError ||
    paymentsError ||
    certificatesError
  ) {
    throw new Error('Could not load this student record.');
  }
  if (!student) notFound();

  // Page through progress rows: one student across many lessons can exceed
  // the PostgREST single-response cap (default 1000 rows).
  // lesson_progress has NO id column live (PK is (student_id, lesson_id)):
  // order by lesson_id, never id.
  const loadProgressRows = async (): Promise<any[]> => {
    const rows: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data: batch, error: progressError } = await adminSupabase
        .from('lesson_progress')
        .select('course_id, lesson_id, completed, coverage_percent, updated_at')
        .eq('student_id', id)
        .order('lesson_id', { ascending: true })
        .range(offset, offset + 999);
      if (progressError) {
        console.error(
          '[admin/students] lesson progress',
          progressError.code || '',
          progressError.message || ''
        );
        throw new Error('Could not load student lesson progress.');
      }
      rows.push(...(batch || []));
      if (!batch || batch.length < 1000) break;
    }
    return rows;
  };
  // Fetch published lessons for all enrolled courses (independent of the
  // progress scan, so both run together below).
  const enrolledCourseIds = Array.from(
    new Set((enrolments || []).map((e: any) => e.course_id).filter(Boolean))
  );
  const loadLessons = async (): Promise<any[]> => {
    const rows: any[] = [];
    if (enrolledCourseIds.length === 0) return rows;
    for (let offset = 0; ; offset += 1000) {
      const { data: batch, error: lessonsError } = await adminSupabase
        .from('lessons')
        .select('id, course_id, type, module:modules!inner(is_published)')
        .in('course_id', enrolledCourseIds)
        .eq('is_published', true)
        .eq('module.is_published', true)
        .order('id', { ascending: true })
        .range(offset, offset + 999);
      if (lessonsError) {
        console.error(
          '[admin/students] lessons',
          lessonsError.code || '',
          lessonsError.message || ''
        );
        throw new Error('Could not load lessons for this student.');
      }
      rows.push(...(batch || []));
      if (!batch || batch.length < 1000) break;
    }
    return rows;
  };

  // Auth-derived email verification (profiles.email_verified is a stale
  // copy for e.g. super_admin) runs alongside both scans.
  const [progressRows, lessons, emailVerifiedById] = await Promise.all([
    loadProgressRows(),
    loadLessons(),
    resolveEmailVerified(adminSupabase, [student], { includeStudents: true }),
  ]);
  const emailVerified =
    emailVerifiedById.get(student.id) ?? Boolean(student.email_verified);

  const lessonCountByCourse = new Map<string, number>();
  const videoLessonCountByCourse = new Map<string, number>();
  let publishedLessonIds = new Set<string>();
  let publishedVideoLessonIds = new Set<string>();
  if (lessons.length > 0) {
    publishedLessonIds = new Set(lessons.map((l: any) => l.id));
    publishedVideoLessonIds = new Set(
      lessons.filter((l: any) => l.type === 'video').map((l: any) => l.id)
    );
    for (const l of lessons) {
      lessonCountByCourse.set(
        l.course_id,
        (lessonCountByCourse.get(l.course_id) || 0) + 1
      );
      if (l.type === 'video') {
        videoLessonCountByCourse.set(
          l.course_id,
          (videoLessonCountByCourse.get(l.course_id) || 0) + 1
        );
      }
    }
  }

  const truncatedSections = [
    enrolmentsCount !== null && enrolmentsCount > (enrolments || []).length
      ? `enrolments (${(enrolments || []).length} of ${enrolmentsCount})`
      : null,
    attemptsCount !== null && attemptsCount > (attempts || []).length
      ? `assessment attempts (${(attempts || []).length} of ${attemptsCount})`
      : null,
    paymentsCount !== null && paymentsCount > (payments || []).length
      ? `payments (${(payments || []).length} of ${paymentsCount})`
      : null,
    certificatesCount !== null && certificatesCount > (certificates || []).length
      ? `certificates (${(certificates || []).length} of ${certificatesCount})`
      : null,
  ].filter(Boolean) as string[];

  const completionByCourse = new Map<string, { completed_at: string; score: number | null }>();
  for (const c of completions || []) {
    completionByCourse.set(c.course_id, {
      completed_at: c.completed_at,
      score: c.score,
    });
  }

  const progressByCourse = new Map<
    string,
    { completedLessons: number; coverageSum: number; trackedRows: number }
  >();
  for (const row of progressRows) {
    if (!publishedLessonIds.has(row.lesson_id)) continue;
    const entry = progressByCourse.get(row.course_id) || {
      completedLessons: 0,
      coverageSum: 0,
      trackedRows: 0,
    };
    if (row.completed) entry.completedLessons += 1;
    if (publishedVideoLessonIds.has(row.lesson_id)) {
      entry.coverageSum += Math.min(100, Math.max(0, Number(row.coverage_percent) || 0));
    }
    entry.trackedRows += 1;
    progressByCourse.set(row.course_id, entry);
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/admin/students"
          className="text-xs font-bold text-jpblue inline-flex min-h-[44px] items-center gap-1 hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Back to Student Directory</span>
        </Link>
        <span className="text-xs text-jpmuted">Joined {formatDate(student.created_at)}</span>
      </div>

      {/* Header & Quick Actions */}
      <div className="card-jp border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
                {student.full_name || 'Anonymous Student'}
              </h1>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                  student.is_active
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-rose-50 text-rose-700'
                }`}
              >
                {student.is_active ? 'Active' : 'Suspended'}
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-600">
                {student.role}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-jpmuted mt-1 break-all">
              {student.email} {student.phone ? `· ${student.phone}` : ''} ·{' '}
              {emailVerified ? 'Email verified' : 'Email unverified'}
            </p>
          </div>
        </div>

        <StudentAccountQuickActions
          studentId={student.id}
          isActive={student.is_active !== false}
          emailVerified={emailVerified}
        />
      </div>

      {truncatedSections.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
        >
          Showing the most recent records only for: {truncatedSections.join(', ')}. Older records
          exist beyond the display limit.
        </div>
      )}

      {/* Edit Student Profile */}
      <EditStudentProfileForm student={student} />

      {/* Enrolments & Course Progress */}
      <section className="space-y-3">
        <h2 className="text-lg font-extrabold text-jpdark">
          Enrolled Courses &amp; Progress ({enrolmentsCount ?? (enrolments || []).length})
        </h2>
        {!enrolments || enrolments.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
            No course enrolments recorded for this student.
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {enrolments.map((e: any) => {
                const totalLessons = lessonCountByCourse.get(e.course_id) || 0;
                const prog = progressByCourse.get(e.course_id) || {
                  completedLessons: 0,
                  coverageSum: 0,
                  trackedRows: 0,
                };
                const pct =
                  totalLessons > 0
                    ? Math.min(100, Math.round((prog.completedLessons / totalLessons) * 100))
                    : 0;
                const videoLessons = videoLessonCountByCourse.get(e.course_id) || 0;
                const avgWatch =
                  videoLessons > 0
                    ? Math.min(100, Math.round(prog.coverageSum / videoLessons))
                    : null;
                const comp = completionByCourse.get(e.course_id);
                const expired = e.expires_at && new Date(e.expires_at).getTime() <= Date.now();
                const status = !e.is_active ? 'Revoked' : expired ? 'Expired' : 'Active';
                return (
                  <div key={e.id} className="card-jp border border-slate-200 bg-white p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-bold text-sm text-jpdark">
                        {e.course?.title || 'Course'}
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                        {status}
                      </span>
                    </div>
                    <div className="text-xs text-jpmuted">
                      Lessons: {prog.completedLessons}/{totalLessons} ({pct}%) · Avg Watch Coverage:{' '}
                      {avgWatch === null ? '—' : `${avgWatch}%`}
                      {prog.trackedRows === 0 && !comp ? ' · Not started' : ''}
                    </div>
                    <div className="text-[11px] text-jpmuted">
                      {comp
                        ? `Completed ${formatDate(comp.completed_at)}`
                        : `Enrolled ${formatDate(e.enrolled_at)}`}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="p-3.5 pl-5">Course</th>
                    <th scope="col" className="p-3.5">Access</th>
                    <th scope="col" className="p-3.5">Lessons Completed</th>
                    <th scope="col" className="p-3.5">Avg Watch Coverage</th>
                    <th scope="col" className="p-3.5 pr-5">Completion</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {enrolments.map((e: any) => {
                    const totalLessons = lessonCountByCourse.get(e.course_id) || 0;
                    const prog = progressByCourse.get(e.course_id) || {
                      completedLessons: 0,
                      coverageSum: 0,
                      trackedRows: 0,
                    };
                    const pct =
                      totalLessons > 0
                        ? Math.min(100, Math.round((prog.completedLessons / totalLessons) * 100))
                        : 0;
                    const videoLessons = videoLessonCountByCourse.get(e.course_id) || 0;
                    const avgWatch =
                      videoLessons > 0
                        ? Math.min(100, Math.round(prog.coverageSum / videoLessons))
                        : null;
                    const comp = completionByCourse.get(e.course_id);
                    const expired =
                      e.expires_at && new Date(e.expires_at).getTime() <= Date.now();
                    const status = !e.is_active ? 'Revoked' : expired ? 'Expired' : 'Active';

                    return (
                      <tr key={e.id}>
                        <td className="p-3.5 pl-5 font-bold text-jpdark">
                          {e.course?.title || 'Course'}
                        </td>
                        <td className="p-3.5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              status === 'Active'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-rose-50 text-rose-700'
                            }`}
                          >
                            {status}
                          </span>
                        </td>
                        <td className="p-3.5 font-semibold text-jpdark">
                          {prog.completedLessons} / {totalLessons} ({pct}%)
                        </td>
                        <td className="p-3.5 text-jpmuted">{avgWatch === null ? '—' : `${avgWatch}%`}</td>
                        <td className="p-3.5 pr-5">
                          {comp ? (
                            <span className="text-emerald-700 font-semibold">
                              Completed {formatDate(comp.completed_at)}
                            </span>
                          ) : (
                            <span className="text-jpmuted">
                              {prog.trackedRows === 0 ? 'Not started' : 'In progress'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Assessment Attempts & Scores */}
      <section className="space-y-3">
        <h2 className="text-lg font-extrabold text-jpdark">
          Assessment Attempts &amp; Scores ({attemptsCount ?? (attempts || []).length})
        </h2>
        {!attempts || attempts.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
            No assessment attempts recorded for this student.
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {attempts.map((a: any) => (
                <div key={a.id} className="card-jp border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-sm text-jpdark">
                        {a.assessment?.title || 'Assessment'}
                      </div>
                      <div className="text-xs text-jpmuted">
                        {a.assessment?.course?.title || 'Course'}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        attemptOutcome(a) === 'Passed'
                          ? 'bg-emerald-50 text-emerald-700'
                          : attemptOutcome(a) === 'Failed'
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {attemptOutcome(a)}
                    </span>
                  </div>
                  <div className="text-xs text-jpdark font-semibold">
                    Score: {a.score !== null ? `${a.score}%` : 'Pending'} (Pass mark{' '}
                    {a.assessment?.pass_mark ?? 0}%)
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <Link
                      href={`/admin/progress/attempts/${a.id}`}
                      aria-label={`Review answers for ${a.assessment?.title || 'assessment'}`}
                      className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-jpblue"
                    >
                      Review Answers
                    </Link>
                    <AttemptResetButton attemptId={a.id} />
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="p-3.5 pl-5">Assessment</th>
                    <th scope="col" className="p-3.5">Course</th>
                    <th scope="col" className="p-3.5">Score</th>
                    <th scope="col" className="p-3.5">Status</th>
                    <th scope="col" className="p-3.5">Submitted</th>
                    <th scope="col" className="p-3.5 text-right pr-5">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {attempts.map((a: any) => (
                    <tr key={a.id}>
                      <td className="p-3.5 pl-5 font-bold text-jpdark">
                        {a.assessment?.title || 'Assessment'}
                      </td>
                      <td className="p-3.5 text-jpmuted">
                        {a.assessment?.course?.title || 'Course'}
                      </td>
                      <td className="p-3.5 font-bold text-jpdark">
                        {a.score !== null ? `${a.score}%` : '—'}
                      </td>
                      <td className="p-3.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            attemptOutcome(a) === 'Passed'
                              ? 'bg-emerald-50 text-emerald-700'
                              : attemptOutcome(a) === 'Failed'
                                ? 'bg-rose-50 text-rose-700'
                                : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {attemptOutcome(a)}
                        </span>
                      </td>
                      <td className="p-3.5 text-jpmuted">
                        {a.submitted_at ? formatDate(a.submitted_at) : 'Not submitted'}
                      </td>
                      <td className="p-3.5 text-right pr-5">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/admin/progress/attempts/${a.id}`}
                            aria-label={`Review answers for ${a.assessment?.title || 'assessment'}`}
                            className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-jpblue hover:bg-blue-50"
                          >
                            Review
                          </Link>
                          <AttemptResetButton attemptId={a.id} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Payments */}
      <section className="space-y-3">
        <h2 className="text-lg font-extrabold text-jpdark">
          Payments ({paymentsCount ?? (payments || []).length})
        </h2>
        {!payments || payments.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
            No payments recorded for this student.
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {payments.map((p: any) => (
                <div key={p.id} className="card-jp border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-mono text-xs font-bold text-jpblue break-all min-w-0">
                      {p.payment_reference}
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700">
                      {p.status}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-jpdark">
                    {formatCurrency(p.amount, p.currency)} — {p.course?.title || 'Course'}
                  </div>
                  <div className="text-[11px] text-jpmuted">{formatDate(p.created_at)}</div>
                  <div className="pt-2 border-t border-slate-100">
                    <PaymentRowActions
                      paymentId={p.id}
                      status={p.status}
                      reference={p.payment_reference}
                      isTest={isTestPayment(p)}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="p-3.5 pl-5">Reference</th>
                    <th scope="col" className="p-3.5">Course</th>
                    <th scope="col" className="p-3.5">Amount</th>
                    <th scope="col" className="p-3.5">Status</th>
                    <th scope="col" className="p-3.5">Date</th>
                    <th scope="col" className="p-3.5 text-right pr-5">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payments.map((p: any) => (
                    <tr key={p.id}>
                      <td className="p-3.5 pl-5 font-mono font-semibold text-jpblue">
                        {p.payment_reference}
                      </td>
                      <td className="p-3.5 text-jpdark">{p.course?.title || 'Course'}</td>
                      <td className="p-3.5 font-bold text-jpdark">
                        {formatCurrency(p.amount, p.currency)}
                      </td>
                      <td className="p-3.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            p.status === 'successful'
                              ? 'bg-emerald-50 text-emerald-700'
                              : p.status === 'pending'
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {p.status}
                        </span>
                      </td>
                      <td className="p-3.5 text-jpmuted">{formatDate(p.created_at)}</td>
                      <td className="p-3.5 text-right pr-5">
                        <PaymentRowActions
                          paymentId={p.id}
                          status={p.status}
                          reference={p.payment_reference}
                          isTest={isTestPayment(p)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Certificates */}
      <section className="space-y-3">
        <h2 className="text-lg font-extrabold text-jpdark">
          Certificates ({certificatesCount ?? (certificates || []).length})
        </h2>
        {!certificates || certificates.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
            No certificates issued to this student yet.
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {certificates.map((cert: any) => (
                <div key={cert.id} className="card-jp border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-mono text-xs font-bold text-jpblue break-all min-w-0">
                      {cert.certificate_number}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        certificateIsValid(cert)
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {certificateIsValid(cert) ? 'Valid' : 'Revoked'}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-jpdark">
                    {cert.course?.title || 'Course'}
                  </div>
                  <div className="text-[11px] text-jpmuted">
                    Issued {formatDate(cert.issued_at)}
                    {cert.revocation_reason ? ` · Revoked: ${cert.revocation_reason}` : ''}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <Link
                      href={`/certificates/verify/${cert.certificate_number}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Verify certificate ${cert.certificate_number} (opens in a new tab)`}
                      className="inline-flex min-h-[44px] items-center gap-1 text-xs font-bold text-jpblue hover:underline"
                    >
                      <span>Verify Page</span>
                      <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                    </Link>
                    <CertificateRowActions
                      certificateId={cert.id}
                      certificateNumber={cert.certificate_number}
                      isValid={certificateIsValid(cert)}
                      callerRole={callerProfile.role}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="p-3.5 pl-5">Certificate #</th>
                    <th scope="col" className="p-3.5">Course</th>
                    <th scope="col" className="p-3.5">Status</th>
                    <th scope="col" className="p-3.5">Issued</th>
                    <th scope="col" className="p-3.5 text-right pr-5">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {certificates.map((cert: any) => (
                    <tr key={cert.id}>
                      <td className="p-3.5 pl-5 font-mono font-bold text-jpblue">
                        <Link
                          href={`/certificates/verify/${cert.certificate_number}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Verify certificate ${cert.certificate_number} (opens in a new tab)`}
                          className="inline-flex min-h-[44px] items-center gap-1 hover:underline"
                        >
                          <span>{cert.certificate_number}</span>
                          <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                        </Link>
                      </td>
                      <td className="p-3.5 text-jpdark">{cert.course?.title || 'Course'}</td>
                      <td className="p-3.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            certificateIsValid(cert)
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {certificateIsValid(cert) ? 'Valid' : 'Revoked'}
                        </span>
                        {cert.revocation_reason && (
                          <div className="text-[10px] text-rose-600 mt-0.5">
                            {cert.revocation_reason}
                          </div>
                        )}
                      </td>
                      <td className="p-3.5 text-jpmuted">{formatDate(cert.issued_at)}</td>
                      <td className="p-3.5 text-right pr-5">
                        <CertificateRowActions
                          certificateId={cert.id}
                          certificateNumber={cert.certificate_number}
                          isValid={certificateIsValid(cert)}
                          callerRole={callerProfile.role}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
