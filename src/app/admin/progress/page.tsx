import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/server';
import { getCurrentAdmin } from '@/lib/current-admin';
import { formatDate } from '@/lib/utils';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import { AttemptResetButton } from '@/components/admin/AttemptResetButton';
import {
  attemptOutcome,
  isPrivilegedAdminRole,
  isValidUuid,
  sanitizePostgrestSearch,
} from '@/lib/admin-ops-validation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertTriangle, Download } from 'lucide-react';

const PAGE_SIZE = 25;
const PROGRESS_PAGE_SIZE = 25;
const MATCHED_STUDENT_CAP = 200;
const ROLLUP_BATCH_SIZE = 1000;
const MAX_ROLLUP_ROWS = 10_000;

/**
 * Server-side log for PostgREST failures (code + message only, no row data)
 * so live schema drift is diagnosable from platform logs instead of an
 * opaque page error.
 */
function logProgressQueryError(
  label: string,
  error: { code?: string; message?: string } | null | undefined
) {
  if (error) {
    console.error('[admin/progress]', label, error.code || '', error.message || '');
  }
}

interface AdminProgressPageProps {
  searchParams: Promise<{
    page?: string;
    progressPage?: string;
    courseId?: string;
    q?: string;
    result?: string;
  }>;
}

export default async function AdminProgressPage({ searchParams }: AdminProgressPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const progressPageNum = parsePageParam(params.progressPage);
  const courseId = isValidUuid(params.courseId) ? params.courseId!.trim() : '';
  const q = (params.q || '').trim().slice(0, 120);
  const rawResult = (params.result || '').trim();
  const resultFilter = ['passed', 'failed', 'in_progress'].includes(rawResult) ? rawResult : '';
  const from = (pageNum - 1) * PAGE_SIZE;
  const progressFrom = (progressPageNum - 1) * PROGRESS_PAGE_SIZE;

  const { user, profile: callerProfile } = await getCurrentAdmin();
  if (!user) redirect('/login?redirect=/admin/progress');
  if (
    !callerProfile ||
    callerProfile.is_active === false ||
    !isPrivilegedAdminRole(callerProfile.role)
  ) {
    redirect('/student/dashboard');
  }

  const adminSupabase = await createAdminClient();
  const nowIso = new Date().toISOString();

  // Optional student search resolution (sanitized PostgREST .or() filter + exact match count).
  // Courses and the student search are independent: run them together.
  const safeQ = q ? sanitizePostgrestSearch(q) : '';
  const [coursesResult, matchedResult] = await Promise.all([
    adminSupabase.from('courses').select('id, title, status').order('title'),
    safeQ
      ? adminSupabase
          .from('profiles')
          .select('id', { count: 'exact' })
          .or(`full_name.ilike.%${safeQ}%,email.ilike.%${safeQ}%`)
          .order('id', { ascending: true })
          .limit(MATCHED_STUDENT_CAP)
      : Promise.resolve(null),
  ]);
  if (coursesResult.error) {
    logProgressQueryError('courses', coursesResult.error);
    throw new Error('Could not load courses for progress.');
  }
  const courses = coursesResult.data || [];

  let matchedStudentIds: string[] | null = null;
  let matchedStudentTotalCount = 0;
  let forceEmptyStudent = false;
  if (matchedResult) {
    if (matchedResult.error) {
      logProgressQueryError('student search', matchedResult.error);
      throw new Error('Could not search students for progress.');
    }
    matchedStudentIds = (matchedResult.data || []).map((p) => p.id);
    matchedStudentTotalCount = matchedResult.count ?? matchedStudentIds.length;
    if (matchedStudentIds.length === 0) forceEmptyStudent = true;
  } else if (q) {
    forceEmptyStudent = true;
  }

  // Exact KPI counts & paginated active enrolments for Enrolled Student Lesson Progress
  let totalActiveEnrolmentsCount = 0;
  let totalCompletionsCount = 0;
  let pagedEnrolments: any[] = [];
  let lessonsData: any[] = [];

  if (!forceEmptyStudent) {
    let activeCountQuery = adminSupabase
      .from('enrolments')
      .select('id', { count: 'exact', head: true })
      .eq('is_active', true)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`);
    if (courseId) activeCountQuery = activeCountQuery.eq('course_id', courseId);
    if (matchedStudentIds) activeCountQuery = activeCountQuery.in('student_id', matchedStudentIds);

    let completionsCountQuery = adminSupabase
      .from('course_completions')
      .select('id', { count: 'exact', head: true });
    if (courseId) completionsCountQuery = completionsCountQuery.eq('course_id', courseId);
    if (matchedStudentIds) completionsCountQuery = completionsCountQuery.in('student_id', matchedStudentIds);

    let pagedEnrolmentsQuery = adminSupabase
      .from('enrolments')
      .select(
        'id, student_id, course_id, is_active, expires_at, enrolled_at, student:profiles!enrolments_student_id_fkey(id, full_name, email), course:courses(id, title)'
      )
      .eq('is_active', true)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('enrolled_at', { ascending: false })
      .order('id', { ascending: false })
      .range(progressFrom, progressFrom + PROGRESS_PAGE_SIZE - 1);
    if (courseId) pagedEnrolmentsQuery = pagedEnrolmentsQuery.eq('course_id', courseId);
    if (matchedStudentIds) pagedEnrolmentsQuery = pagedEnrolmentsQuery.in('student_id', matchedStudentIds);

    // Published lessons drive every denominator below; PostgREST caps a
    // single response (default 1000 rows), so page through all of them
    // instead of silently undercounting totalLessons. The lessons scan is
    // independent of the counts/page, so it runs alongside them.
    const loadLessons = async (): Promise<any[]> => {
      const rows: any[] = [];
      for (let offset = 0; ; offset += ROLLUP_BATCH_SIZE) {
        let lessonsQuery = adminSupabase
          .from('lessons')
          .select('id, course_id, type, module:modules!inner(is_published)')
          .eq('is_published', true)
          .eq('module.is_published', true)
          .order('id', { ascending: true })
          .range(offset, offset + ROLLUP_BATCH_SIZE - 1);
        if (courseId) lessonsQuery = lessonsQuery.eq('course_id', courseId);
        const { data: batch, error: lessonsError } = await lessonsQuery;
        if (lessonsError) {
          logProgressQueryError('published lessons', lessonsError);
          throw new Error('Could not load published lessons for progress.');
        }
        rows.push(...(batch || []));
        if (!batch || batch.length < ROLLUP_BATCH_SIZE) break;
      }
      return rows;
    };

    const [
      { count: activeCount, error: activeCountError },
      { count: compCount, error: compCountError },
      { data: pagedRows, error: pagedRowsError },
      loadedLessons,
    ] = await Promise.all([
      activeCountQuery,
      completionsCountQuery,
      pagedEnrolmentsQuery,
      loadLessons(),
    ]);
    if (activeCountError || compCountError || pagedRowsError) {
      logProgressQueryError('active enrolments count', activeCountError);
      logProgressQueryError('completions count', compCountError);
      logProgressQueryError('paged enrolments', pagedRowsError);
      throw new Error('Could not load student progress.');
    }

    totalActiveEnrolmentsCount = activeCount ?? 0;
    totalCompletionsCount = compCount ?? 0;
    pagedEnrolments = pagedRows || [];
    lessonsData = loadedLessons;
  }

  // Query lesson_progress and completions strictly scoped to the visible progress page
  const pageStudentIds = Array.from(
    new Set(pagedEnrolments.map((e: any) => e.student_id).filter(Boolean))
  );
  const pageCourseIds = Array.from(
    new Set(pagedEnrolments.map((e: any) => e.course_id).filter(Boolean))
  );

  let pageProgressRows: any[] = [];
  let pageCompletionRows: any[] = [];
  if (pageStudentIds.length > 0 && pageCourseIds.length > 0) {
    // 25 enrolments x many lessons can exceed the PostgREST row cap;
    // page through progress rows so completed counts are not truncated.
    // lesson_progress has NO id column live (PK is (student_id, lesson_id),
    // see student dashboard / lib/certificates): order by the PK, never id.
    const loadPageProgress = async (): Promise<any[]> => {
      const rows: any[] = [];
      for (let offset = 0; ; offset += ROLLUP_BATCH_SIZE) {
        const { data: batch, error: progError } = await adminSupabase
          .from('lesson_progress')
          .select('student_id, course_id, lesson_id, completed, coverage_percent')
          .in('student_id', pageStudentIds)
          .in('course_id', pageCourseIds)
          .order('student_id', { ascending: true })
          .order('lesson_id', { ascending: true })
          .range(offset, offset + ROLLUP_BATCH_SIZE - 1);
        if (progError) {
          logProgressQueryError('lesson progress', progError);
          throw new Error('Could not load lesson progress.');
        }
        rows.push(...(batch || []));
        if (!batch || batch.length < ROLLUP_BATCH_SIZE) break;
      }
      return rows;
    };
    const [loadedProgress, compResult] = await Promise.all([
      loadPageProgress(),
      adminSupabase
        .from('course_completions')
        .select('student_id, course_id')
        .in('student_id', pageStudentIds)
        .in('course_id', pageCourseIds),
    ]);
    if (compResult.error) {
      logProgressQueryError('page completions', compResult.error);
      throw new Error('Could not load course completions.');
    }
    pageProgressRows = loadedProgress;
    pageCompletionRows = compResult.data || [];
  }

  // Bounded batch rollup for Course Completion Rates (up to MAX_ROLLUP_ROWS = 10,000)
  const rollupEnrolments: any[] = [];
  const rollupCompletions: any[] = [];
  const enrolmentsRollupTruncated = totalActiveEnrolmentsCount > MAX_ROLLUP_ROWS;
  const completionsRollupTruncated = totalCompletionsCount > MAX_ROLLUP_ROWS;
  const rollupTruncated = enrolmentsRollupTruncated || completionsRollupTruncated;

  // Assessment attempts depend only on the filters, so start that query
  // now and let it run alongside the rollup scans below.
  const loadAttempts = async (): Promise<{ rows: any[]; total: number }> => {
    if (forceEmptyStudent) return { rows: [], total: 0 };
    let attemptsQuery = adminSupabase
      .from('assessment_attempts')
      .select(
        `
        id, assessment_id, student_id, score, passed, started_at, submitted_at, time_taken_seconds,
        student:profiles(id, full_name, email),
        assessment:assessments${courseId ? '!inner' : ''}(id, title, pass_mark, course_id, course:courses(id, title))
      `,
        { count: 'exact' }
      )
      .order('started_at', { ascending: false })
      .order('id', { ascending: false });

    if (courseId) {
      attemptsQuery = attemptsQuery.eq('assessment.course_id', courseId);
    }
    if (matchedStudentIds) {
      attemptsQuery = attemptsQuery.in('student_id', matchedStudentIds);
    }
    if (resultFilter === 'passed') {
      attemptsQuery = attemptsQuery.eq('passed', true).not('submitted_at', 'is', null);
    } else if (resultFilter === 'failed') {
      attemptsQuery = attemptsQuery.eq('passed', false).not('submitted_at', 'is', null);
    } else if (resultFilter === 'in_progress') {
      attemptsQuery = attemptsQuery.is('submitted_at', null);
    }

    const { data: attemptsRows, count, error: attemptsError } =
      await attemptsQuery.range(from, from + PAGE_SIZE - 1);
    if (attemptsError) {
      logProgressQueryError('assessment attempts', attemptsError);
      throw new Error('Could not load assessment attempts.');
    }
    const rows = attemptsRows || [];
    return { rows, total: count ?? rows.length };
  };
  const attemptsPromise = loadAttempts();

  if (!forceEmptyStudent && totalActiveEnrolmentsCount > 0) {
    // Enrolment and completion rollups are independent scans: run both
    // batch loops together instead of one after the other. Course titles
    // come from the courses list already loaded above, so the enrolment
    // scan needs no per-row course embed.
    const loadRollupEnrolments = async (): Promise<any[]> => {
      const rows: any[] = [];
      const targetEnrolments = Math.min(totalActiveEnrolmentsCount, MAX_ROLLUP_ROWS);
      for (let offset = 0; offset < targetEnrolments; offset += ROLLUP_BATCH_SIZE) {
        const end = Math.min(offset + ROLLUP_BATCH_SIZE - 1, targetEnrolments - 1);
        let batchQuery = adminSupabase
          .from('enrolments')
          .select('student_id, course_id')
          .eq('is_active', true)
          .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
          .order('enrolled_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, end);
        if (courseId) batchQuery = batchQuery.eq('course_id', courseId);
        if (matchedStudentIds) batchQuery = batchQuery.in('student_id', matchedStudentIds);
        const { data: batch, error: batchError } = await batchQuery;
        if (batchError) {
          logProgressQueryError('rollup enrolments', batchError);
          throw new Error('Could not load completion summary.');
        }
        if (!batch || batch.length === 0) break;
        rows.push(...batch);
        if (batch.length < ROLLUP_BATCH_SIZE) break;
      }
      return rows;
    };

    const loadRollupCompletions = async (): Promise<any[]> => {
      const rows: any[] = [];
      const targetCompletions = Math.min(totalCompletionsCount, MAX_ROLLUP_ROWS);
      for (let offset = 0; offset < targetCompletions; offset += ROLLUP_BATCH_SIZE) {
        const end = Math.min(offset + ROLLUP_BATCH_SIZE - 1, targetCompletions - 1);
        let compBatchQuery = adminSupabase
          .from('course_completions')
          .select('student_id, course_id')
          .order('completed_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, end);
        if (courseId) compBatchQuery = compBatchQuery.eq('course_id', courseId);
        if (matchedStudentIds) compBatchQuery = compBatchQuery.in('student_id', matchedStudentIds);
        const { data: batch, error: compBatchError } = await compBatchQuery;
        if (compBatchError) {
          logProgressQueryError('rollup completions', compBatchError);
          throw new Error('Could not load completion summary.');
        }
        if (!batch || batch.length === 0) break;
        rows.push(...batch);
        if (batch.length < ROLLUP_BATCH_SIZE) break;
      }
      return rows;
    };

    const [loadedEnrolments, loadedCompletions] = await Promise.all([
      loadRollupEnrolments(),
      loadRollupCompletions(),
    ]);
    rollupEnrolments.push(...loadedEnrolments);
    rollupCompletions.push(...loadedCompletions);
  }

  const { rows: attempts, total: totalAttemptsCount } = await attemptsPromise;

  // Build published lesson count lookup
  const publishedLessonCountByCourse = new Map<string, number>();
  const publishedVideoLessonCountByCourse = new Map<string, number>();
  for (const l of lessonsData) {
    publishedLessonCountByCourse.set(
      l.course_id,
      (publishedLessonCountByCourse.get(l.course_id) || 0) + 1
    );
    if (l.type === 'video') {
      publishedVideoLessonCountByCourse.set(
        l.course_id,
        (publishedVideoLessonCountByCourse.get(l.course_id) || 0) + 1
      );
    }
  }

  // Visible progress page maps
  const pageCompletedKeySet = new Set<string>();
  for (const c of pageCompletionRows) {
    pageCompletedKeySet.add(`${c.student_id}:${c.course_id}`);
  }

  const studentCourseProgressMap = new Map<
    string,
    { completedLessons: number; coverageSum: number; trackedRows: number }
  >();
  const publishedLessonIds = new Set(lessonsData.map((l: any) => l.id));
  const publishedVideoLessonIds = new Set(
    lessonsData.filter((l: any) => l.type === 'video').map((l: any) => l.id)
  );
  for (const p of pageProgressRows) {
    if (!publishedLessonIds.has(p.lesson_id)) continue;
    const k = `${p.student_id}:${p.course_id}`;
    const entry =
      studentCourseProgressMap.get(k) || { completedLessons: 0, coverageSum: 0, trackedRows: 0 };
    if (p.completed) entry.completedLessons += 1;
    entry.trackedRows += 1;
    // Watch coverage is a video metric: non-video rows are forced to 100 on
    // completion and would inflate/dilute the average if included.
    if (publishedVideoLessonIds.has(p.lesson_id)) {
      // Use recorded coverage: a video auto-completes at >=90%, so forcing
      // completed rows to 100 would overstate average watch coverage.
      entry.coverageSum += Math.min(100, Math.max(0, Number(p.coverage_percent) || 0));
    }
    studentCourseProgressMap.set(k, entry);
  }

  // Course completion rate summary across bounded rollup
  const rollupCompletedKeySet = new Set<string>();
  for (const c of rollupCompletions) {
    rollupCompletedKeySet.add(`${c.student_id}:${c.course_id}`);
  }

  const courseStatsMap = new Map<
    string,
    { title: string; enrolled: number; completed: number; totalLessons: number }
  >();
  const courseTitleById = new Map(courses.map((c: any) => [c.id, c.title]));
  for (const e of rollupEnrolments) {
    const entry = courseStatsMap.get(e.course_id) || {
      title: courseTitleById.get(e.course_id) || 'Course',
      enrolled: 0,
      completed: 0,
      totalLessons: publishedLessonCountByCourse.get(e.course_id) || 0,
    };
    entry.enrolled += 1;
    if (rollupCompletedKeySet.has(`${e.student_id}:${e.course_id}`)) {
      entry.completed += 1;
    }
    courseStatsMap.set(e.course_id, entry);
  }
  const courseSummaries = Array.from(courseStatsMap.entries()).map(([cid, stats]) => ({
    courseId: cid,
    ...stats,
    ratePct: stats.enrolled > 0 ? Math.round((stats.completed / stats.enrolled) * 100) : 0,
  }));

  const overallPassed = attempts.filter((a) => a.submitted_at && a.passed === true).length;
  const overallSubmitted = attempts.filter(
    (a) => Boolean(a.submitted_at) && a.passed !== null
  ).length;

  const exportParams = new URLSearchParams({ type: 'completions' });
  if (courseId) exportParams.set('courseId', courseId);
  if (q) exportParams.set('q', q);

  const baseFilterParams = {
    courseId: courseId || undefined,
    q: q || undefined,
    result: resultFilter || undefined,
  };
  const hasFilters = Boolean(courseId || q || resultFilter);
  const studentMatchTruncated = matchedStudentTotalCount > MATCHED_STUDENT_CAP;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
            Student Progress, Completion &amp; Gradebook
          </h1>
          <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
            Track watched lesson coverage, course completion rates, and review or reset assessment attempts.
          </p>
        </div>
        <a
          href={`/api/admin/export?${exportParams.toString()}`}
          className="btn-outline text-xs py-2.5 px-4 font-bold inline-flex items-center gap-1.5 min-h-[44px] self-start sm:self-auto"
        >
          <Download aria-hidden="true" className="h-4 w-4" />
          <span>Export Completions CSV</span>
        </a>
      </div>

      {/* Filters */}
      <form
        method="GET"
        action="/admin/progress"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-start"
      >
        <div>
          <label
            htmlFor="progress-q"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Student Name or Email
          </label>
          <input
            id="progress-q"
            name="q"
            defaultValue={q}
            placeholder="Search student..."
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-base sm:text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="progress-courseId"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Course
          </label>
          <select
            id="progress-courseId"
            name="courseId"
            defaultValue={courseId}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-base sm:text-xs text-jpdark"
          >
            <option value="">All courses</option>
            {courses.map((c: any) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="progress-result"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Attempt Outcome
          </label>
          <select
            id="progress-result"
            name="result"
            defaultValue={resultFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-base sm:text-xs text-jpdark"
          >
            <option value="">All outcomes</option>
            <option value="passed">Passed</option>
            <option value="failed">Failed</option>
            <option value="in_progress">In Progress</option>
          </select>
        </div>

        <div>
          <div aria-hidden="true" className="hidden sm:block min-h-8 mb-1" />
          <div className="flex items-center gap-2">
          <button
            type="submit"
            className="flex-1 min-h-[44px] rounded-lg bg-jpblue px-4 py-2 text-xs font-bold text-white hover:opacity-95"
          >
            Apply filters
          </button>
          {hasFilters && (
            <Link
              href="/admin/progress"
              className="min-h-[44px] inline-flex items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Clear
            </Link>
          )}
          </div>
        </div>
      </form>

      {studentMatchTruncated && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900"
        >
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Search matched {matchedStudentTotalCount} students; displaying progress and gradebook
            records for the first {MATCHED_STUDENT_CAP} matches. Narrow your query for exact results.
          </span>
        </div>
      )}

      {rollupTruncated && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex items-start gap-2.5 text-xs text-amber-900"
        >
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Course Completion Rates below summarize the most recent {MAX_ROLLUP_ROWS.toLocaleString()}{' '}
            records (KPI totals and CSV export remain complete). Filter by a specific course for an
            exact breakdown.
          </span>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Active Seats (Filtered)
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-jpdark">
            {totalActiveEnrolmentsCount}
          </CardContent>
        </Card>
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Course Completions
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-emerald-700">
            {totalCompletionsCount}
          </CardContent>
        </Card>
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Assessment Attempts
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-jpdark">
            {totalAttemptsCount}
          </CardContent>
        </Card>
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Page Pass Rate
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-jpblue">
            {overallSubmitted > 0
              ? `${Math.round((overallPassed / overallSubmitted) * 100)}%`
              : '—'}
          </CardContent>
        </Card>
      </div>

      {/* Course Completion Rates */}
      <section className="space-y-3">
        <h2 className="text-lg font-extrabold text-jpdark">Course Completion Rates</h2>
        {courseSummaries.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
            No active enrolments match the current filters.
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {courseSummaries.map((cs) => (
                <div
                  key={cs.courseId}
                  className="card-jp border border-slate-200 bg-white p-4 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-sm text-jpdark">{cs.title}</div>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-blue-50 text-jpblue shrink-0">
                      {cs.ratePct}%
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-xs">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">Lessons</div>
                      <div className="font-semibold text-jpdark">{cs.totalLessons}</div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">Enrolled</div>
                      <div className="font-semibold text-jpdark">{cs.enrolled}</div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">Completed</div>
                      <div className="font-semibold text-emerald-700">{cs.completed}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="p-3.5 pl-5">Course</th>
                    <th scope="col" className="p-3.5">Published Lessons</th>
                    <th scope="col" className="p-3.5">Active Enrolments</th>
                    <th scope="col" className="p-3.5">Completed</th>
                    <th scope="col" className="p-3.5 pr-5">Completion Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {courseSummaries.map((cs) => (
                    <tr key={cs.courseId}>
                      <td className="p-3.5 pl-5 font-bold text-jpdark">{cs.title}</td>
                      <td className="p-3.5 text-jpmuted">{cs.totalLessons}</td>
                      <td className="p-3.5 font-semibold text-jpdark">{cs.enrolled}</td>
                      <td className="p-3.5 font-semibold text-emerald-700">{cs.completed}</td>
                      <td className="p-3.5 pr-5 font-extrabold text-jpblue">{cs.ratePct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Enrolment Lesson Progress */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold text-jpdark">
            Enrolled Student Lesson Progress
          </h2>
          <span className="text-xs font-semibold text-jpmuted">
            {totalActiveEnrolmentsCount} active seat{totalActiveEnrolmentsCount === 1 ? '' : 's'}
          </span>
        </div>

        {pagedEnrolments.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-6 text-xs text-jpmuted">
            No active student progress rows to display.
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {pagedEnrolments.map((e: any) => {
                const totalLessons = publishedLessonCountByCourse.get(e.course_id) || 0;
                const prog = studentCourseProgressMap.get(`${e.student_id}:${e.course_id}`) || {
                  completedLessons: 0,
                  coverageSum: 0,
                  trackedRows: 0,
                };
                const pct =
                  totalLessons > 0
                    ? Math.min(100, Math.round((prog.completedLessons / totalLessons) * 100))
                    : 0;
                const videoLessons = publishedVideoLessonCountByCourse.get(e.course_id) || 0;
                const avgCov =
                  videoLessons > 0
                    ? Math.min(100, Math.round(prog.coverageSum / videoLessons))
                    : null;
                const isDone = pageCompletedKeySet.has(`${e.student_id}:${e.course_id}`);

                return (
                  <div key={e.id} className="card-jp border border-slate-200 bg-white p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <Link
                          href={`/admin/students/${e.student_id}`}
                          className="inline-flex min-h-[44px] items-center font-bold text-sm text-jpdark hover:text-jpblue"
                        >
                          {e.student?.full_name || 'Student'}
                        </Link>
                        <div className="text-xs text-jpmuted">{e.course?.title}</div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          isDone
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-blue-50 text-jpblue'
                        }`}
                      >
                        {isDone ? 'Completed' : prog.trackedRows === 0 ? 'Not Started' : `${pct}%`}
                      </span>
                    </div>
                    <div className="text-xs text-jpmuted">
                      {prog.completedLessons}/{totalLessons} lessons · Avg watch coverage{' '}
                      {avgCov === null ? '—' : `${avgCov}%`}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="p-3.5 pl-5">Student</th>
                    <th scope="col" className="p-3.5">Course</th>
                    <th scope="col" className="p-3.5">Lessons Completed</th>
                    <th scope="col" className="p-3.5">Avg Watch Coverage</th>
                    <th scope="col" className="p-3.5 pr-5">Course Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pagedEnrolments.map((e: any) => {
                    const totalLessons = publishedLessonCountByCourse.get(e.course_id) || 0;
                    const prog = studentCourseProgressMap.get(`${e.student_id}:${e.course_id}`) || {
                      completedLessons: 0,
                      coverageSum: 0,
                      trackedRows: 0,
                    };
                    const pct =
                      totalLessons > 0
                        ? Math.min(100, Math.round((prog.completedLessons / totalLessons) * 100))
                        : 0;
                    const videoLessons =
                      publishedVideoLessonCountByCourse.get(e.course_id) || 0;
                    const avgCov =
                      videoLessons > 0
                        ? Math.min(100, Math.round(prog.coverageSum / videoLessons))
                        : null;
                    const isDone = pageCompletedKeySet.has(`${e.student_id}:${e.course_id}`);

                    return (
                      <tr key={e.id}>
                        <td className="p-3.5 pl-5">
                          <Link
                            href={`/admin/students/${e.student_id}`}
                            className="font-bold text-jpdark hover:text-jpblue hover:underline"
                          >
                            {e.student?.full_name || 'Student'}
                          </Link>
                          <div className="text-[11px] text-jpmuted break-all">{e.student?.email}</div>
                        </td>
                        <td className="p-3.5 font-medium text-jpdark">{e.course?.title}</td>
                        <td className="p-3.5 font-bold text-jpdark">
                          {prog.completedLessons} / {totalLessons} ({pct}%)
                        </td>
                        <td className="p-3.5 text-jpmuted">{avgCov === null ? '—' : `${avgCov}%`}</td>
                        <td className="p-3.5 pr-5">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              isDone
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-blue-50 text-jpblue'
                            }`}
                          >
                            {isDone
                              ? 'Completed'
                              : prog.trackedRows === 0
                                ? 'Not Started'
                                : 'In Progress'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        <Pagination
          currentPage={progressPageNum}
          totalItems={totalActiveEnrolmentsCount}
          pageSize={PROGRESS_PAGE_SIZE}
          basePath="/admin/progress"
          pageParam="progressPage"
          ariaLabel="Lesson progress pagination"
          extraParams={{
            ...baseFilterParams,
            page: pageNum > 1 ? String(pageNum) : undefined,
          }}
        />
      </section>

      {/* Assessment Gradebook */}
      <section className="space-y-3">
        <h2 className="text-lg font-extrabold text-jpdark">Assessment Gradebook</h2>

        {attempts.length === 0 ? (
          <div className="card-jp border border-slate-200 bg-white p-10 text-center">
            <p className="text-sm font-bold text-jpdark">No assessment attempts found</p>
            <p className="text-xs text-jpmuted mt-1">
              Attempts appear here once students start or submit course assessments.
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-3 md:hidden">
              {attempts.map((a: any) => (
                <div key={a.id} className="card-jp border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <Link
                        href={`/admin/students/${a.student_id}`}
                        className="inline-flex min-h-[44px] items-center font-bold text-sm text-jpdark hover:text-jpblue"
                      >
                        {a.student?.full_name || a.student?.email || 'Student'}
                      </Link>
                      <div className="text-xs text-jpmuted">{a.assessment?.title}</div>
                      <div className="text-[11px] text-slate-500">
                        {a.assessment?.course?.title}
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
                  <div className="text-xs font-bold text-jpdark">
                    Score: {a.score !== null ? `${a.score}%` : 'Pending'} · Pass:{' '}
                    {a.assessment?.pass_mark ?? 0}%
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                    <Link
                      href={`/admin/progress/attempts/${a.id}`}
                      aria-label={`Review breakdown for ${a.student?.full_name || a.student?.email || 'student'} — ${a.assessment?.title || 'assessment'}`}
                      className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-jpblue"
                    >
                      Review Breakdown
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
                    <th scope="col" className="p-4 pl-5">Student</th>
                    <th scope="col" className="p-4">Assessment</th>
                    <th scope="col" className="p-4">Course</th>
                    <th scope="col" className="p-4">Score</th>
                    <th scope="col" className="p-4">Outcome</th>
                    <th scope="col" className="p-4">Submitted</th>
                    <th scope="col" className="p-4 text-right pr-5">Review / Reset</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {attempts.map((a: any) => (
                    <tr key={a.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-4 pl-5">
                        <Link
                          href={`/admin/students/${a.student_id}`}
                          className="font-bold text-jpdark hover:text-jpblue hover:underline"
                        >
                          {a.student?.full_name || 'Student'}
                        </Link>
                        <div className="text-[11px] text-jpmuted break-all">{a.student?.email}</div>
                      </td>
                      <td className="p-4 font-semibold text-jpdark">
                        {a.assessment?.title || 'Assessment'}
                      </td>
                      <td className="p-4 text-jpmuted">
                        {a.assessment?.course?.title || 'Course'}
                      </td>
                      <td className="p-4 font-extrabold text-jpdark">
                        {a.score !== null ? `${a.score}%` : '—'}
                        <span className="text-[10px] font-normal text-jpmuted ml-1">
                          / {a.assessment?.pass_mark ?? 0}%
                        </span>
                      </td>
                      <td className="p-4">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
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
                      <td className="p-4 text-jpmuted whitespace-nowrap">
                        {a.submitted_at ? formatDate(a.submitted_at) : 'Not submitted'}
                      </td>
                      <td className="p-4 text-right pr-5">
                        <div className="inline-flex items-center gap-2">
                          <Link
                            href={`/admin/progress/attempts/${a.id}`}
                            aria-label={`Review breakdown for ${a.student?.full_name || a.student?.email || 'student'} — ${a.assessment?.title || 'assessment'}`}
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

        <Pagination
          currentPage={pageNum}
          totalItems={totalAttemptsCount}
          pageSize={PAGE_SIZE}
          basePath="/admin/progress"
          ariaLabel="Assessment gradebook pagination"
          extraParams={{
            ...baseFilterParams,
            progressPage: progressPageNum > 1 ? String(progressPageNum) : undefined,
          }}
        />
      </section>
    </div>
  );
}
