import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/server';
import { getCurrentAdmin } from '@/lib/current-admin';
import { formatDate } from '@/lib/utils';
import { Pagination, parsePageParam } from '@/components/ui/Pagination';
import {
  CertificateRowActions,
  IssueCertificateForm,
} from '@/components/admin/CertificateActions';
import {
  certificateIsValid,
  escapeLike,
  isPrivilegedAdminRole,
  isValidUuid,
  sanitizePostgrestSearch,
} from '@/lib/admin-ops-validation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ExternalLink, AlertTriangle } from 'lucide-react';

const PAGE_SIZE = 25;
const INITIAL_STUDENT_LIMIT = 100;
const MATCHED_STUDENT_CAP = 200;

interface AdminCertificatesPageProps {
  searchParams: Promise<{
    page?: string;
    q?: string;
    courseId?: string;
    status?: string;
  }>;
}

export default async function AdminCertificatesPage({
  searchParams,
}: AdminCertificatesPageProps) {
  const params = await searchParams;
  const pageNum = parsePageParam(params.page);
  const q = (params.q || '').trim().slice(0, 120);
  const courseId = isValidUuid(params.courseId) ? params.courseId!.trim() : '';
  const rawStatus = (params.status || '').trim();
  const statusFilter = rawStatus === 'valid' || rawStatus === 'revoked' ? rawStatus : '';
  const from = (pageNum - 1) * PAGE_SIZE;

  const { user, profile: callerProfile } = await getCurrentAdmin();
  if (!user) redirect('/login?redirect=/admin/certificates');
  if (
    !callerProfile ||
    callerProfile.is_active === false ||
    !isPrivilegedAdminRole(callerProfile.role)
  ) {
    redirect('/student/dashboard');
  }

  const adminSupabase = await createAdminClient();

  const [
    { data: settings, error: settingsError },
    { data: studentsData, count: totalStudentCount, error: studentsError },
    { data: coursesData, error: coursesError },
    { count: validCount, error: validCountError },
    { count: revokedCount, error: revokedCountError },
  ] = await Promise.all([
    adminSupabase.from('platform_settings').select('certificates_enabled').single(),
    adminSupabase
      .from('profiles')
      .select('id, full_name, email', { count: 'exact' })
      .eq('role', 'student')
      .eq('is_active', true)
      .order('full_name', { ascending: true })
      .limit(INITIAL_STUDENT_LIMIT),
    adminSupabase.from('courses').select('id, title').order('title', { ascending: true }),
    adminSupabase
      .from('certificates')
      .select('id', { count: 'exact', head: true })
      .eq('is_valid', true)
      .is('revoked_at', null),
    adminSupabase
      .from('certificates')
      .select('id', { count: 'exact', head: true })
      .or('is_valid.eq.false,revoked_at.not.is.null'),
  ]);

  // Fail loudly: silently rendering empty KPIs / "issuance disabled" on a
  // query error would mislead revoke/reissue decisions.
  if (settingsError || studentsError || coursesError || validCountError || revokedCountError) {
    throw new Error('Could not load certificates administration data.');
  }

  const safeOrQ = q ? sanitizePostgrestSearch(q) : '';
  const safeLikeQ = q ? escapeLike(q) : '';
  let matchedStudentIds: string[] = [];
  let matchedStudentTotalCount = 0;

  if (safeOrQ) {
    const {
      data: matchedProfiles,
      count: matchedProfilesCount,
      error: matchedProfilesError,
    } = await adminSupabase
      .from('profiles')
      .select('id', { count: 'exact' })
      .or(`full_name.ilike.%${safeOrQ}%,email.ilike.%${safeOrQ}%`)
      .order('id', { ascending: true })
      .limit(MATCHED_STUDENT_CAP);
    if (matchedProfilesError) throw new Error('Could not search students for certificates.');
    matchedStudentIds = (matchedProfiles || []).map((p) => p.id);
    matchedStudentTotalCount = matchedProfilesCount ?? matchedStudentIds.length;
  }

  let certQuery = adminSupabase
    .from('certificates')
    .select(
      `
      id, student_id, course_id, certificate_number, issued_at, revoked_at, revocation_reason, is_valid, metadata,
      student:profiles(id, full_name, email),
      course:courses(id, title)
    `,
      { count: 'exact' }
    )
    .order('issued_at', { ascending: false })
    .order('id', { ascending: false });

  if (courseId) certQuery = certQuery.eq('course_id', courseId);
  if (statusFilter === 'valid') {
    certQuery = certQuery.eq('is_valid', true).is('revoked_at', null);
  } else if (statusFilter === 'revoked') {
    certQuery = certQuery.or('is_valid.eq.false,revoked_at.not.is.null');
  }

  if (q) {
    if (matchedStudentIds.length > 0 && safeOrQ) {
      certQuery = certQuery.or(
        `certificate_number.ilike.%${safeOrQ}%,student_id.in.(${matchedStudentIds.join(',')})`
      );
    } else if (safeLikeQ) {
      certQuery = certQuery.ilike('certificate_number', `%${safeLikeQ}%`);
    }
  }

  const { data: certsData, count, error: certsError } = await certQuery.range(
    from,
    from + PAGE_SIZE - 1
  );
  if (certsError) throw new Error('Could not load certificates.');
  const certificates = certsData || [];
  const totalCount = count ?? certificates.length;
  const studentMatchTruncated = matchedStudentTotalCount > MATCHED_STUDENT_CAP;

  const extraParams = {
    q: q || undefined,
    courseId: courseId || undefined,
    status: statusFilter || undefined,
  };
  const hasFilters = Boolean(q || courseId || statusFilter);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-extrabold text-jpdark tracking-tight">
          Certificates Administration
        </h1>
        <p className="text-xs sm:text-sm text-jpmuted mt-0.5">
          Audit issued credentials, revoke compromised or refunded certificates, and reissue or grant
          verified completions.
        </p>
      </div>

      {!settings?.certificates_enabled && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex items-start gap-3 text-xs text-amber-900">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Certificate Issuance Disabled</p>
            <p className="mt-0.5">
              Global certificate generation is currently turned off in Platform Settings. You can
              inspect and revoke existing credentials, while issuing or reissuing requires enabling
              certificates first.
            </p>
          </div>
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Total Certificates
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-jpdark">
            {(validCount || 0) + (revokedCount || 0)}
          </CardContent>
        </Card>
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Active &amp; Valid
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-emerald-700">
            {validCount || 0}
          </CardContent>
        </Card>
        <Card className="border border-slate-200">
          <CardHeader className="pb-1">
            <CardTitle className="text-[11px] font-bold uppercase text-jpmuted">
              Revoked
            </CardTitle>
          </CardHeader>
          <CardContent className="text-2xl font-extrabold text-rose-700">
            {revokedCount || 0}
          </CardContent>
        </Card>
      </div>

      <IssueCertificateForm
        students={studentsData || []}
        courses={coursesData || []}
        callerRole={callerProfile.role}
        totalStudentCount={totalStudentCount ?? (studentsData || []).length}
        certificatesEnabled={Boolean(settings?.certificates_enabled)}
      />

      {/* Search / Filter */}
      <form
        method="GET"
        action="/admin/certificates"
        className="card-jp border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-start"
      >
        <div>
          <label
            htmlFor="cert-q"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Certificate # or Student
          </label>
          <input
            id="cert-q"
            name="q"
            defaultValue={q}
            placeholder="JP-CERT-... or student email"
            className="w-full h-11 rounded-lg border border-slate-200 px-3 text-base sm:text-xs text-jpdark"
          />
        </div>

        <div>
          <label
            htmlFor="cert-courseId"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Course
          </label>
          <select
            id="cert-courseId"
            name="courseId"
            defaultValue={courseId}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-base sm:text-xs text-jpdark"
          >
            <option value="">All courses</option>
            {(coursesData || []).map((c: any) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="cert-status"
            className="flex min-h-8 items-end text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1"
          >
            Validity Status
          </label>
          <select
            id="cert-status"
            name="status"
            defaultValue={statusFilter}
            className="w-full h-11 rounded-lg border border-slate-200 bg-white px-3 text-base sm:text-xs text-jpdark"
          >
            <option value="">All statuses</option>
            <option value="valid">Valid</option>
            <option value="revoked">Revoked</option>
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
              href="/admin/certificates"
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
            Search matched {matchedStudentTotalCount} students; displaying certificates for the
            first {MATCHED_STUDENT_CAP} matches. Narrow your search by certificate number or email.
          </span>
        </div>
      )}

      {certificates.length === 0 ? (
        <div className="card-jp border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-bold text-jpdark">
            {hasFilters ? 'No certificates match your filters' : 'No certificates issued yet'}
          </p>
          <p className="text-xs text-jpmuted mt-1">
            {hasFilters
              ? 'Try clearing your filter criteria.'
              : 'Certificates appear here once eligible students earn or are granted them.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile stacked cards (< md) */}
          <div className="space-y-3 md:hidden">
            {certificates.map((cert: any) => (
              <div
                key={cert.id}
                className="card-jp border border-slate-200 bg-white p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <Link
                    href={`/certificates/verify/${cert.certificate_number}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Verify certificate ${cert.certificate_number} (opens in a new tab)`}
                    className="font-mono text-xs font-bold text-jpblue inline-flex min-h-[44px] items-center gap-1 hover:underline break-all"
                  >
                    <span>{cert.certificate_number}</span>
                    <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
                  </Link>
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

                <div>
                  {cert.student?.id ? (
                    <Link
                      href={`/admin/students/${cert.student.id}`}
                      className="font-bold text-sm text-jpdark hover:text-jpblue"
                    >
                      {cert.student?.full_name || 'Student'}
                    </Link>
                  ) : (
                    <div className="font-bold text-sm text-jpdark">Student</div>
                  )}
                  <div className="text-xs text-jpmuted break-all">{cert.student?.email}</div>
                </div>

                <div className="text-xs font-semibold text-jpdark">
                  {cert.course?.title || 'Course'}
                </div>

                <div className="text-[11px] text-jpmuted">
                  Issued {formatDate(cert.issued_at)}
                  {cert.revoked_at ? ` · Revoked ${formatDate(cert.revoked_at)}` : ''}
                  {cert.revocation_reason ? ` (${cert.revocation_reason})` : ''}
                </div>

                <div className="pt-2 border-t border-slate-100">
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

          {/* Desktop table (>= md) */}
          <div className="hidden md:block card-jp overflow-x-auto border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                <tr>
                  <th scope="col" className="p-4 pl-5">Certificate #</th>
                  <th scope="col" className="p-4">Student</th>
                  <th scope="col" className="p-4">Course</th>
                  <th scope="col" className="p-4">Issued</th>
                  <th scope="col" className="p-4">Status</th>
                  <th scope="col" className="p-4 text-right pr-5">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {certificates.map((cert: any) => (
                  <tr key={cert.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="p-4 pl-5 font-mono font-bold text-jpblue whitespace-nowrap">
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
                    <td className="p-4">
                      {cert.student?.id ? (
                        <Link
                          href={`/admin/students/${cert.student.id}`}
                          className="font-bold text-jpdark hover:text-jpblue hover:underline"
                        >
                          {cert.student?.full_name || 'Student'}
                        </Link>
                      ) : (
                        <div className="font-bold text-jpdark">Student</div>
                      )}
                      <div className="text-[11px] text-jpmuted break-all">{cert.student?.email}</div>
                    </td>
                    <td className="p-4 text-jpdark font-medium">
                      {cert.course?.title || 'Course'}
                    </td>
                    <td className="p-4 text-jpmuted whitespace-nowrap">
                      {formatDate(cert.issued_at)}
                    </td>
                    <td className="p-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          certificateIsValid(cert)
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {certificateIsValid(cert) ? 'Valid' : 'Revoked'}
                      </span>
                      {cert.revocation_reason && (
                        <div className="text-[10px] text-rose-600 mt-1 max-w-xs">
                          {cert.revocation_reason}
                        </div>
                      )}
                    </td>
                    <td className="p-4 text-right pr-5">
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

      <Pagination
        currentPage={pageNum}
        totalItems={totalCount}
        pageSize={PAGE_SIZE}
        basePath="/admin/certificates"
        extraParams={extraParams}
      />
    </div>
  );
}
