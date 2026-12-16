import { NextRequest, NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { CSV_BOM, serializeCsvRow } from '@/lib/csv';
import { writeAuditLog, normalizeIpAddress } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import { mfaRequiredForRole } from '@/lib/security';
import {
  escapeLike,
  isPrivilegedAdminRole,
  isValidUuid,
  sanitizePostgrestSearch,
} from '@/lib/admin-ops-validation';

const BATCH_SIZE = 1_000;
const MAX_EXPORT_ROWS = 100_000;
const MATCHED_ID_CAP = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EXPORT_TYPES = new Set(['revenue', 'enrolments', 'completions', 'students']);

function isValidDateInput(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export async function GET(request: NextRequest) {
  const clientIp = normalizeIpAddress(
    request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip')
  );
  const requestId = request.headers.get('x-request-id') || request.headers.get('x-vercel-id');
  const userAgent = request.headers.get('user-agent');
  const url = new URL(request.url);
  const rawType = (url.searchParams.get('type') || '').trim().toLowerCase();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    await writeAuditLog(
      null,
      'export.csv',
      'export',
      rawType || undefined,
      { reason: 'unauthorized' },
      { outcome: 'denied', ip: clientIp, requestId, userAgent }
    );
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();

  if (!profile || profile.is_active === false || !isPrivilegedAdminRole(profile.role)) {
    await writeAuditLog(
      user.id,
      'export.csv',
      'export',
      rawType || undefined,
      { reason: 'forbidden' },
      { outcome: 'denied', actorRole: profile?.role ?? null, ip: clientIp, requestId, userAgent }
    );
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // MFA parity with /admin pages: middleware only gates pathname '/admin*',
  // so this /api route must enforce AAL2 itself. Without this, a password-only
  // (aal1) admin session could bulk-export student PII/revenue via service role.
  if (mfaRequiredForRole(profile.role)) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== 'aal2') {
      await writeAuditLog(
        user.id,
        'export.csv',
        'export',
        rawType || undefined,
        { reason: 'mfa_aal2_required' },
        { outcome: 'denied', actorRole: profile.role, ip: clientIp, requestId, userAgent }
      );
      return NextResponse.json(
        { error: 'MFA verification required. Open /mfa and verify, then retry.' },
        { status: 403 }
      );
    }
  }

  if (!EXPORT_TYPES.has(rawType)) {
    await writeAuditLog(
      user.id,
      'export.csv',
      'export',
      rawType || undefined,
      { reason: 'invalid_export_type' },
      { outcome: 'failure', actorRole: profile.role, ip: clientIp, requestId, userAgent }
    );
    return NextResponse.json(
      { error: 'Invalid export type. Expected revenue, enrolments, completions, or students.' },
      { status: 400 }
    );
  }
  const type = rawType;

  const rate = await checkRateLimit(`admin:csv_export:${user.id}`, 30, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      user.id,
      'export.csv',
      'export',
      type,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: profile.role, ip: clientIp, requestId, userAgent }
    );
    return NextResponse.json(
      { error: rate.message || 'Too many exports. Please wait and try again.' },
      { status: 429 }
    );
  }

  const courseIdParam = (url.searchParams.get('courseId') || '').trim();
  const courseId = isValidUuid(courseIdParam) ? courseIdParam : '';
  const fromParam = (url.searchParams.get('from') || '').trim();
  const toParam = (url.searchParams.get('to') || '').trim();
  const fromDate = isValidDateInput(fromParam) ? fromParam : '';
  const toDate = isValidDateInput(toParam) ? toParam : '';
  const currencyFilter = (url.searchParams.get('currency') || '').trim().toUpperCase();
  const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();
  const qRaw = (url.searchParams.get('q') || '').trim().slice(0, 120);
  // Fail closed on invalid filters instead of silently widening a PII export.
  const allowedStatusesByType: Record<string, string[]> = {
    revenue: ['pending', 'successful', 'failed', 'refunded'],
    enrolments: ['active', 'revoked', 'expired'],
    completions: [],
    students: ['active', 'suspended', 'inactive'],
  };
  const invalidFilter =
    (courseIdParam && !courseId) ||
    (fromParam && !fromDate) ||
    (toParam && !toDate) ||
    (fromDate && toDate && fromDate > toDate) ||
    (currencyFilter && (type !== 'revenue' || !['NGN', 'USD'].includes(currencyFilter))) ||
    (courseId && type === 'students') ||
    (statusFilter && !allowedStatusesByType[type].includes(statusFilter));
  if (invalidFilter) {
    return NextResponse.json({ error: 'Invalid export filter.' }, { status: 400 });
  }
  const safeOrQ = qRaw ? sanitizePostgrestSearch(qRaw) : '';
  const safeLikeQ = qRaw ? escapeLike(qRaw) : '';

  const adminSupabase = await createAdminClient();
  const todayStamp = new Date().toISOString().slice(0, 10);

  let matchedStudentIds: string[] = [];
  let forceEmpty = false;

  if (type === 'enrolments' || type === 'completions' || type === 'revenue') {
    if (safeOrQ) {
      const profilesRes = await adminSupabase
        .from('profiles')
        .select('id', { count: 'exact' })
        .or(`full_name.ilike.%${safeOrQ}%,email.ilike.%${safeOrQ}%`)
        .order('id', { ascending: true })
        .limit(MATCHED_ID_CAP);
      if (profilesRes.error) {
        return NextResponse.json(
          { error: 'Could not resolve export search. Please try again.' },
          { status: 500 }
        );
      }
      // Capping matched IDs would silently drop rows from a financial/PII
      // export. Fail closed and make the admin narrow the search instead.
      if ((profilesRes.count ?? 0) > MATCHED_ID_CAP) {
        await writeAuditLog(
          user.id,
          'export.csv',
          'export',
          type,
          { reason: 'search_match_cap_exceeded' },
          { outcome: 'denied', actorRole: profile.role, ip: clientIp, requestId, userAgent }
        );
        return NextResponse.json(
          {
            error: `Search matches more than ${MATCHED_ID_CAP} students. Narrow your search (e.g. full email) before exporting.`,
          },
          { status: 422 }
        );
      }
      matchedStudentIds = (profilesRes.data || []).map((p) => p.id);
      if (type !== 'revenue' && matchedStudentIds.length === 0) {
        forceEmpty = true;
      }
    } else if (qRaw && type !== 'revenue') {
      // Revenue still searches payment_reference via a plain .ilike()
      // parameter below, matching the payments screen; enrolments and
      // completions force empty on an unsanitizable student search.
      forceEmpty = true;
    }
  } else if (type === 'students' && qRaw && !safeOrQ) {
    forceEmpty = true;
  }

  const headersByType: Record<string, string[]> = {
    revenue: [
      'Payment Reference',
      'Date (UTC)',
      'Verified At (UTC)',
      'Status',
      'Currency',
      'Amount',
      'Discount Code',
      'Discount Amount',
      'Course Title',
      'Student Name',
      'Student Email',
    ],
    enrolments: [
      'Enrolment ID',
      'Student Name',
      'Student Email',
      'Course Title',
      'Status',
      'Enrolled At (UTC)',
      'Expires At (UTC)',
      'Notes',
    ],
    completions: [
      'Completion ID',
      'Student Name',
      'Student Email',
      'Course Title',
      'Completed At (UTC)',
      'Score',
    ],
    students: [
      'Student ID',
      'Full Name',
      'Email',
      'Phone',
      'Account Status',
      'Email Verified',
      'Enrolment Count',
      'Joined At (UTC)',
    ],
  };

  const applyRevenueFilters = (qBuilder: any) => {
    let query = qBuilder.eq('is_test', false);
    if (courseId) query = query.eq('course_id', courseId);
    if (currencyFilter === 'NGN' || currencyFilter === 'USD') {
      query = query.eq('currency', currencyFilter);
    }
    if (['pending', 'successful', 'failed', 'refunded'].includes(statusFilter)) {
      query = query.eq('status', statusFilter);
    }
    if (fromDate) query = query.gte('created_at', `${fromDate}T00:00:00.000Z`);
    if (toDate) query = query.lte('created_at', `${toDate}T23:59:59.999Z`);
    if (safeOrQ && matchedStudentIds.length > 0) {
      query = query.or(
        `payment_reference.ilike.%${safeOrQ}%,student_id.in.(${matchedStudentIds.join(',')})`
      );
    } else if (safeLikeQ) {
      query = query.ilike('payment_reference', `%${safeLikeQ}%`);
    }
    return query;
  };

  const applyEnrolmentFilters = (qBuilder: any) => {
    let query = qBuilder;
    if (courseId) query = query.eq('course_id', courseId);
    const nowIso = new Date().toISOString();
    if (statusFilter === 'active') query = query.eq('is_active', true).or(`expires_at.is.null,expires_at.gt.${nowIso}`);
    if (statusFilter === 'expired') query = query.eq('is_active', true).lte('expires_at', nowIso);
    if (statusFilter === 'revoked') query = query.eq('is_active', false);
    if (fromDate) query = query.gte('enrolled_at', `${fromDate}T00:00:00.000Z`);
    if (toDate) query = query.lte('enrolled_at', `${toDate}T23:59:59.999Z`);
    if (matchedStudentIds.length > 0) {
      query = query.in('student_id', matchedStudentIds);
    }
    return query;
  };

  const applyCompletionFilters = (qBuilder: any) => {
    let query = qBuilder;
    if (courseId) query = query.eq('course_id', courseId);
    if (fromDate) query = query.gte('completed_at', `${fromDate}T00:00:00.000Z`);
    if (toDate) query = query.lte('completed_at', `${toDate}T23:59:59.999Z`);
    if (matchedStudentIds.length > 0) {
      query = query.in('student_id', matchedStudentIds);
    }
    return query;
  };

  const applyStudentFilters = (qBuilder: any) => {
    let query = qBuilder.eq('role', 'student');
    if (statusFilter === 'active') query = query.eq('is_active', true);
    if (statusFilter === 'suspended' || statusFilter === 'inactive') {
      query = query.eq('is_active', false);
    }
    if (fromDate) query = query.gte('created_at', `${fromDate}T00:00:00.000Z`);
    if (toDate) query = query.lte('created_at', `${toDate}T23:59:59.999Z`);
    if (safeOrQ) {
      query = query.or(
        `full_name.ilike.%${safeOrQ}%,email.ilike.%${safeOrQ}%,phone.ilike.%${safeOrQ}%`
      );
    }
    return query;
  };

  let totalMatchingCount = 0;
  if (!forceEmpty) {
    let countRes: { count: number | null; error: { message?: string } | null };
    if (type === 'revenue') {
      countRes = await applyRevenueFilters(
        adminSupabase.from('payments').select('id', { count: 'exact', head: true })
      );
    } else if (type === 'enrolments') {
      countRes = await applyEnrolmentFilters(
        adminSupabase.from('enrolments').select('id', { count: 'exact', head: true })
      );
    } else if (type === 'completions') {
      countRes = await applyCompletionFilters(
        adminSupabase.from('course_completions').select('id', { count: 'exact', head: true })
      );
    } else {
      countRes = await applyStudentFilters(
        adminSupabase.from('profiles').select('id', { count: 'exact', head: true })
      );
    }

    if (countRes.error) {
      await writeAuditLog(
        user.id,
        'export.csv',
        'export',
        type,
        { reason: countRes.error.message || 'db_error' },
        { outcome: 'failure', actorRole: profile.role, ip: clientIp, requestId, userAgent }
      );
      return NextResponse.json(
        { error: countRes.error.message || 'Could not execute export query.' },
        { status: 500 }
      );
    }
    totalMatchingCount = countRes.count ?? 0;
  }

  const csvHeaders = headersByType[type];
  const filtersSummary = {
    course_id: courseId || null,
    from: fromDate || null,
    to: toDate || null,
    currency: currencyFilter || null,
    status: statusFilter || null,
    q: qRaw ? qRaw.slice(0, 120) : null,
  };

  // A browser download cannot surface the X-Export-Truncated header, so
  // silently capping at MAX_EXPORT_ROWS would hand over an incomplete
  // financial/PII file that looks complete. Fail closed, as with the
  // search-match cap above, and make the admin narrow the filters.
  if (totalMatchingCount > MAX_EXPORT_ROWS) {
    await writeAuditLog(
      user.id,
      'export.csv',
      'export',
      type,
      {
        reason: 'export_row_cap_exceeded',
        total_matching_count: totalMatchingCount,
        filters: filtersSummary,
      },
      { outcome: 'denied', actorRole: profile.role, ip: clientIp, requestId, userAgent }
    );
    return NextResponse.json(
      {
        error: `Export matches ${totalMatchingCount} rows, over the ${MAX_EXPORT_ROWS}-row limit. Narrow the filters (e.g. date range or course) before exporting.`,
      },
      { status: 422 }
    );
  }
  const truncated = false;

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let exportedCount = 0;
      try {
        controller.enqueue(encoder.encode(CSV_BOM + serializeCsvRow(csvHeaders)));

        if (!forceEmpty && totalMatchingCount > 0) {
          for (let offset = 0; offset < MAX_EXPORT_ROWS; offset += BATCH_SIZE) {
            if (request.signal.aborted) {
              throw new Error('Export aborted by client disconnect.');
            }
            const rangeEnd = Math.min(offset + BATCH_SIZE - 1, MAX_EXPORT_ROWS - 1);
            let batchRows: any[] | null = null;
            let batchError: { message?: string } | null = null;

            if (type === 'revenue') {
              const res = await applyRevenueFilters(
                adminSupabase
                  .from('payments')
                  .select(
                    'payment_reference, created_at, verified_at, status, currency, amount, discount_code, discount_amount, student:profiles(full_name, email), course:courses(title)'
                  )
                  .order('created_at', { ascending: false })
                  .order('id', { ascending: false })
              ).range(offset, rangeEnd);
              batchRows = res.data;
              batchError = res.error;
            } else if (type === 'enrolments') {
              const res = await applyEnrolmentFilters(
                adminSupabase
                  .from('enrolments')
                  .select(
                    'id, enrolled_at, expires_at, is_active, notes, student:profiles!enrolments_student_id_fkey(full_name, email), course:courses(title)'
                  )
                  .order('enrolled_at', { ascending: false })
                  .order('id', { ascending: false })
              ).range(offset, rangeEnd);
              batchRows = res.data;
              batchError = res.error;
            } else if (type === 'completions') {
              const res = await applyCompletionFilters(
                adminSupabase
                  .from('course_completions')
                  .select(
                    'id, student_id, course_id, completed_at, score, student:profiles(full_name, email), course:courses(title)'
                  )
                  .order('completed_at', { ascending: false })
                  .order('id', { ascending: false })
              ).range(offset, rangeEnd);
              batchRows = res.data;
              batchError = res.error;
            } else {
              const res = await applyStudentFilters(
                adminSupabase
                  .from('profiles')
                  .select(
                    'id, full_name, email, phone, is_active, email_verified, created_at, enrolments!enrolments_student_id_fkey(count)'
                  )
                  .order('created_at', { ascending: false })
                  .order('id', { ascending: false })
              ).range(offset, rangeEnd);
              batchRows = res.data;
              batchError = res.error;
            }

            if (batchError) {
              throw new Error(batchError.message || 'Database stream error during CSV export.');
            }

            const rows = batchRows || [];
            if (rows.length === 0) break;

            let chunk = '';
            for (const item of rows) {
              if (type === 'revenue') {
                chunk += serializeCsvRow([
                  item.payment_reference,
                  item.created_at,
                  item.verified_at || '',
                  item.status,
                  item.currency,
                  item.amount,
                  item.discount_code || '',
                  item.discount_amount ?? '',
                  item.course?.title || '',
                  item.student?.full_name || '',
                  item.student?.email || '',
                ]);
              } else if (type === 'enrolments') {
                const expired =
                  item.expires_at && new Date(item.expires_at).getTime() <= Date.now();
                const derivedStatus = !item.is_active
                  ? 'Revoked'
                  : expired
                    ? 'Expired'
                    : 'Active';
                chunk += serializeCsvRow([
                  item.id,
                  item.student?.full_name || '',
                  item.student?.email || '',
                  item.course?.title || '',
                  derivedStatus,
                  item.enrolled_at,
                  item.expires_at || '',
                  item.notes || '',
                ]);
              } else if (type === 'completions') {
                chunk += serializeCsvRow([
                  item.id,
                  item.student?.full_name || '',
                  item.student?.email || '',
                  item.course?.title || '',
                  item.completed_at,
                  item.score ?? '',
                ]);
              } else {
                chunk += serializeCsvRow([
                  item.id,
                  item.full_name || '',
                  item.email,
                  item.phone || '',
                  item.is_active ? 'Active' : 'Suspended',
                  item.email_verified ? 'Yes' : 'No',
                  item.enrolments?.[0]?.count ?? 0,
                  item.created_at,
                ]);
              }
            }
            controller.enqueue(encoder.encode(chunk));
            exportedCount += rows.length;

            if (rows.length < BATCH_SIZE) break;
          }
        }

        await writeAuditLog(
          user.id,
          'export.csv',
          'export',
          type,
          {
            row_count: exportedCount,
            total_matching_count: totalMatchingCount,
            truncated,
            filters: filtersSummary,
          },
          { outcome: 'success', actorRole: profile.role, ip: clientIp, requestId, userAgent }
        );
        controller.close();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unexpected export error';
        await writeAuditLog(
          user.id,
          'export.csv',
          'export',
          type,
          {
            row_count: exportedCount,
            total_matching_count: totalMatchingCount,
            reason: msg,
            filters: filtersSummary,
          },
          { outcome: 'failure', actorRole: profile.role, ip: clientIp, requestId, userAgent }
        );
        controller.error(err);
      }
    },
  });

  const safeFilename = `jp-academy-${type}-${todayStamp}.csv`;
  return new NextResponse(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeFilename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Export-Total-Count': String(totalMatchingCount),
      'X-Export-Truncated': truncated ? 'true' : 'false',
    },
  });
}
