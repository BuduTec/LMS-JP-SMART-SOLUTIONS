'use server';

/**
 * Item 5 (16 Dec 2026): contact inbox, bulk actions, email broadcast
 * (draft + test only), assignments grading.
 *
 * Guardrails on every mutation:
 * - requireRole() first (role from profiles only; MFA AAL2 for staff roles
 *   via mfaRequiredForRole inside requireRole), plus fresh step-up
 *   verification for anything that emails people or acts in bulk.
 * - Per-caller rate limits (rate_limit_events) before the work.
 * - Audit log row for success, failure and denied attempts. Message/feedback
 *   bodies are never copied into audit details.
 * - Service-role writes only after the checks above; RLS is the backstop.
 * - Broadcast live send is hard-blocked in code (no env flag): test sends go
 *   only to the signed-in admin's own auth email. Segments count only
 *   students who explicitly opted in (default off).
 */

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { createAdminClient } from '@/lib/supabase/server';
import { requireRole, type Caller } from '@/lib/roles';
import { requireStepUp } from '@/lib/security';
import { writeAuditLog, type AuditAction } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import { normalizeAndValidateEmail, sendEmail } from '@/lib/email';
import { notifyUsers } from '@/lib/notifications';
import { escapeHtml, sanitizeHref } from '@/lib/format';
import { notExpiredFilter } from '@/lib/enrolments';
import { escapeLike, isValidPhone } from '@/lib/admin-ops-validation';
import {
  BROADCAST_SCAN_CAP,
  BULK_ENROL_CAP,
  BULK_NOTIFY_CAP,
  CONTACT_STATUSES,
  MIGRATION_HINT,
  isMissingSchemaError,
  isUuid,
  parseIdList,
  parseUserImportCsv,
  validateGrade,
  type BroadcastSegment,
} from '@/lib/item5-validation';
import type { FormActionState } from '@/actions/admin';

type AdminClient = Awaited<ReturnType<typeof createAdminClient>>;

async function guard(
  auditAction: AuditAction,
  opts: { stepUp?: boolean; instructor?: boolean } = {}
): Promise<{ caller: Caller } | { error: string }> {
  try {
    const caller = await requireRole(
      opts.instructor ? ['admin', 'super_admin', 'instructor'] : ['admin', 'super_admin']
    );
    if (opts.stepUp) await requireStepUp(caller.userId);
    return { caller };
  } catch (err) {
    await writeAuditLog(null, auditAction, undefined, undefined, { reason: 'permission_denied' }, { outcome: 'denied' });
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }
}

async function rate(
  caller: Caller,
  auditAction: AuditAction,
  key: string,
  max: number,
  windowSeconds: number
): Promise<string | null> {
  const limit = await checkRateLimit(`item5:${key}:${caller.userId}`, max, windowSeconds);
  if (!limit.allowed) {
    await writeAuditLog(caller.userId, auditAction, undefined, undefined, { reason: 'rate_limited' }, { outcome: 'denied', actorRole: caller.role });
    return limit.message || 'Too many attempts. Please wait and try again.';
  }
  return null;
}

function paragraphsToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, '<br/>')}</p>`)
    .join('');
}

// =============================================================================
// 1. CONTACT INBOX
// =============================================================================

export async function updateContactMessageAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('contact.status_updated');
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'contact.status_updated', 'contact-update', 60, 3600);
  if (limited) return { error: limited };

  const id = String(formData.get('id') || '');
  const status = String(formData.get('status') || '');
  const noteRaw = String(formData.get('internalNote') || '').trim();
  const assignedRaw = String(formData.get('assignedTo') || '').trim();
  if (!isUuid(id)) return { error: 'Invalid message.' };
  if (!(CONTACT_STATUSES as readonly string[]).includes(status)) return { error: 'Choose a valid status.' };
  if (noteRaw.length > 2000) return { error: 'Internal note is too long (maximum 2,000 characters).' };
  if (assignedRaw && !isUuid(assignedRaw)) return { error: 'Invalid assignee.' };

  const admin = await createAdminClient();
  const { data: existing, error: existingError } = await admin
    .from('contact_messages')
    .select('id, status, replied_at')
    .eq('id', id)
    .maybeSingle();
  if (existingError) {
    return { error: isMissingSchemaError(existingError) ? MIGRATION_HINT : 'Could not load the message.' };
  }
  if (!existing) return { error: 'That message no longer exists.' };
  // A manual "replied" with no reply trail would falsely claim an email was
  // sent and block the real reply. Only the reply action may set it.
  if (status === 'replied' && !existing.replied_at) {
    return { error: 'Use "Send reply email" to mark this replied — status alone cannot claim a reply was sent.' };
  }
  // Moving a replied message back to an un-replied status clears the trail
  // so a fresh reply becomes possible (e.g. recovery if a reply claim was
  // saved but the process died before sending). That re-opens the door to a
  // second email to the sender, so it needs fresh step-up and is audited.
  const clearingTrail = Boolean(existing.replied_at) && status !== 'replied' && status !== 'archived';
  if (clearingTrail) {
    try {
      await requireStepUp(caller.userId);
    } catch (err) {
      await writeAuditLog(caller.userId, 'contact.status_updated', 'contact_message', id, { reason: 'trail_clear_step_up_denied' }, { outcome: 'denied', actorRole: caller.role });
      return { error: err instanceof Error ? err.message : 'Step-up verification required.' };
    }
  }
  if (assignedRaw) {
    const { data: assignee, error: assigneeError } = await admin
      .from('profiles')
      .select('id, role, is_active')
      .eq('id', assignedRaw)
      .maybeSingle();
    if (assigneeError || !assignee || assignee.is_active === false || !['admin', 'super_admin', 'instructor'].includes(assignee.role)) {
      return { error: 'Assignee must be an active staff member.' };
    }
  }

  const { data: updated, error } = await admin
    .from('contact_messages')
    .update({
      status,
      internal_note: noteRaw || null,
      assigned_to: assignedRaw || null,
      ...(clearingTrail ? { reply_body: null, replied_at: null, replied_by: null } : {}),
    })
    .eq('id', id)
    .select('id, status')
    .maybeSingle();
  if (error) {
    return { error: isMissingSchemaError(error) ? MIGRATION_HINT : 'Could not update the message.' };
  }
  if (!updated) return { error: 'That message no longer exists.' };

  await writeAuditLog(caller.userId, 'contact.status_updated', 'contact_message', id, {
    status,
    assigned: Boolean(assignedRaw),
    has_note: Boolean(noteRaw),
    trail_cleared: clearingTrail,
  }, { actorRole: caller.role });
  revalidatePath('/admin/contact-messages');
  return { success: 'Message updated.' };
}

export async function replyContactMessageAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('contact.replied', { stepUp: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'contact.replied', 'contact-reply', 20, 3600);
  if (limited) return { error: limited };

  const id = String(formData.get('id') || '');
  const body = String(formData.get('body') || '').trim();
  if (!isUuid(id)) return { error: 'Invalid message.' };
  if (body.length < 10 || body.length > 5000) {
    return { error: 'Reply must be between 10 and 5,000 characters.' };
  }

  const admin = await createAdminClient();
  const { data: message, error: fetchError } = await admin
    .from('contact_messages')
    .select('id, name, email, course_interest, status, replied_at')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) return { error: isMissingSchemaError(fetchError) ? MIGRATION_HINT : 'Could not load the message.' };
  if (!message) return { error: 'That message no longer exists.' };
  if (message.status === 'replied' || message.replied_at) {
    return { error: 'This message has already been replied to. Duplicate replies are blocked to avoid spamming the sender.' };
  }
  const to = normalizeAndValidateEmail(message.email);
  if (!to) return { error: 'The sender email on this message is not valid.' };

  const subject = message.course_interest
    ? `Re: your enquiry about ${String(message.course_interest).slice(0, 80)} — JP Smart Solutions Academy`
    : 'Re: your message to JP Smart Solutions Academy';
  const html = `<p>Hello ${escapeHtml(String(message.name || 'there').slice(0, 80))},</p>${paragraphsToHtml(body)}<p>JP Smart Solutions Academy</p>`;

  // Claim BEFORE sending (CAS on replied_at IS NULL + not already replied):
  // two concurrent replies cannot both reach the provider, and the stored
  // trail always matches the body that was claimed for sending. If the
  // provider call fails, the claim is rolled back so a retry is possible;
  // the deterministic idempotency key protects the ambiguous case where the
  // provider accepted the email but the response was lost. If the process
  // dies after claiming but before sending, the message shows as replied
  // with the trail saved and an admin can clear it (step-up, audited) via
  // the status form — fail-closed against duplicate email, never silent.
  const claimedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await admin
    .from('contact_messages')
    .update({
      status: 'replied',
      reply_body: body,
      replied_at: claimedAt,
      replied_by: caller.userId,
    })
    .eq('id', id)
    .is('replied_at', null)
    .neq('status', 'replied')
    .select('id')
    .maybeSingle();
  if (claimError) {
    return { error: isMissingSchemaError(claimError) ? MIGRATION_HINT : 'Could not claim this message for reply.' };
  }
  if (!claimed) {
    return { error: 'This message has already been replied to (or a reply is in progress). Duplicate replies are blocked to avoid spamming the sender.' };
  }

  const sent = await sendEmail({
    to,
    subject,
    html,
    replyTo: 'academy@jpsmartsolutions.com',
    idempotencyKey: `contact-reply:${id}`,
  });
  if (!sent.success) {
    const { data: rolledBack } = await admin
      .from('contact_messages')
      .update({ status: message.status, reply_body: null, replied_at: null, replied_by: null })
      .eq('id', id)
      .eq('replied_at', claimedAt)
      .eq('replied_by', caller.userId)
      .eq('status', 'replied')
      .select('id')
      .maybeSingle();
    await writeAuditLog(caller.userId, 'contact.replied', 'contact_message', id, { reason: 'email_failed', claim_rolled_back: Boolean(rolledBack) }, { outcome: 'failure', actorRole: caller.role });
    return {
      error: rolledBack
        ? `Reply email failed: ${sent.error}. The message was not marked as replied; you can retry.`
        : `Reply email failed: ${sent.error}. The reply claim could not be rolled back, so the message still shows as replied — clear it via the status form (step-up) before retrying, and check whether the email actually arrived first.`,
    };
  }

  await writeAuditLog(caller.userId, 'contact.replied', 'contact_message', id, { status: 'replied' }, { actorRole: caller.role });
  revalidatePath('/admin/contact-messages');
  return { success: `Reply sent to ${to}.` };
}

// =============================================================================
// 2. BULK ACTIONS
// =============================================================================

async function activeStudents(admin: AdminClient, ids: string[]) {
  const { data, error } = await admin
    .from('profiles')
    .select('id, full_name, email')
    .in('id', ids)
    .eq('role', 'student')
    .eq('is_active', true);
  if (error) throw error;
  return data || [];
}

export async function bulkEnrolAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('bulk.enrolled', { stepUp: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'bulk.enrolled', 'bulk-enrol', 10, 3600);
  if (limited) return { error: limited };

  const courseId = String(formData.get('courseId') || '');
  if (!isUuid(courseId)) return { error: 'Choose a course.' };
  const parsed = parseIdList(formData.getAll('studentIds'), BULK_ENROL_CAP);
  if (parsed.error) return { error: parsed.error };
  const notesRaw = String(formData.get('notes') || '').trim();
  if (notesRaw.length > 500) return { error: 'Enrolment note is too long (maximum 500 characters).' };
  const notes = notesRaw || 'Bulk administrative enrolment';

  const admin = await createAdminClient();
  const { data: course, error: courseError } = await admin.from('courses').select('id, title, status').eq('id', courseId).maybeSingle();
  if (courseError) return { error: 'Could not load the course.' };
  if (!course) return { error: 'That course no longer exists.' };
  if (!['published', 'coming_soon'].includes(course.status)) {
    return { error: `Bulk enrolment needs a published or coming-soon course (this one is ${course.status}).` };
  }

  let students;
  try {
    students = await activeStudents(admin, parsed.ids);
  } catch {
    return { error: 'Could not load the selected students.' };
  }
  if (students.length === 0) return { error: 'None of the selected accounts are active students.' };
  const skippedInactive = parsed.ids.length - students.length;

  const { data: existing, error: existingError } = await admin
    .from('enrolments')
    .select('student_id, is_active, expires_at')
    .eq('course_id', courseId)
    .in('student_id', students.map((s) => s.id));
  if (existingError) return { error: 'Could not check existing enrolments.' };
  const existingByStudent = new Map((existing || []).map((e) => [e.student_id as string, e]));

  const toInsert: string[] = [];
  const toReactivate: { studentId: string; wasActive: boolean; expiresAt: string | null }[] = [];
  let alreadyEnrolled = 0;
  for (const student of students) {
    const row = existingByStudent.get(student.id);
    if (!row) toInsert.push(student.id);
    else if (row.is_active && (!row.expires_at || new Date(row.expires_at).getTime() > Date.now())) alreadyEnrolled++;
    else toReactivate.push({ studentId: student.id, wasActive: Boolean(row.is_active), expiresAt: row.expires_at ?? null });
  }

  let inserted = 0;
  let reactivated = 0;
  let failed = 0;
  const grantedIds: string[] = [];
  if (toInsert.length > 0) {
    const { data, error } = await admin
      .from('enrolments')
      .insert(toInsert.map((studentId) => ({
        student_id: studentId,
        course_id: courseId,
        is_active: true,
        enrolled_by: caller.userId,
        notes,
      })))
      .select('student_id');
    if (error && error.code === '23505') {
      // Unique(student,course) race only: fall back row-by-row so one clash
      // does not fail the whole batch, and count honestly. Any other batch
      // error (FK, timeout, ...) is a failure for the whole insert set —
      // blindly retrying row-by-row would mask it and could double-grant
      // notifications for rows whose state is unknown.
      for (const studentId of toInsert) {
        const { error: rowError } = await admin.from('enrolments').insert({
          student_id: studentId, course_id: courseId, is_active: true, enrolled_by: caller.userId, notes,
        });
        if (!rowError) { inserted++; grantedIds.push(studentId); }
        else if (rowError.code === '23505') alreadyEnrolled++;
        else failed++;
      }
    } else if (error) {
      failed += toInsert.length;
    } else {
      inserted = data?.length ?? 0;
      grantedIds.push(...(data || []).map((r) => r.student_id as string));
    }
  }
  for (const target of toReactivate) {
    // CAS on the exact state we read: a concurrent revoke or a fresh paid
    // enrolment (new expiry) must not be silently overwritten / made
    // indefinite by this bulk grant.
    let update = admin
      .from('enrolments')
      .update({ is_active: true, expires_at: null, enrolled_by: caller.userId, enrolled_at: new Date().toISOString(), notes })
      .eq('student_id', target.studentId)
      .eq('course_id', courseId)
      .eq('is_active', target.wasActive);
    update = target.expiresAt ? update.eq('expires_at', target.expiresAt) : update.is('expires_at', null);
    const { data, error } = await update.select('student_id').maybeSingle();
    if (!error && data) { reactivated++; grantedIds.push(target.studentId); }
    else failed++;
  }

  const granted = grantedIds;
  // In-app only (no bulk email = no spam risk). Batch-scoped dedup key.
  const batchId = randomUUID();
  if (granted.length > 0) {
    await notifyUsers(granted, {
      title: `Enrolled: ${course.title}`,
      body: `You have been enrolled in "${course.title}" by the Academy team.`,
      link: '/student/dashboard',
    }, { category: 'admin', eventKey: (uid) => `bulk-enrol:${batchId}:${uid}` });
  }

  await writeAuditLog(caller.userId, 'bulk.enrolled', 'course', courseId, {
    requested: parsed.ids.length,
    inserted,
    reactivated,
    already_enrolled: alreadyEnrolled,
    skipped_inactive_or_non_student: skippedInactive,
    failed,
  }, { actorRole: caller.role, outcome: failed > 0 ? 'failure' : 'success' });
  revalidatePath('/admin/bulk-actions');
  revalidatePath('/admin/enrolments');
  return {
    success: `Bulk enrolment done: ${inserted} new, ${reactivated} reactivated, ${alreadyEnrolled} already enrolled, ${skippedInactive} skipped (inactive or not a student)${failed ? `, ${failed} FAILED — check and retry those` : ''}.`,
  };
}

export async function bulkNotifyAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('bulk.notified', { stepUp: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'bulk.notified', 'bulk-notify', 10, 3600);
  if (limited) return { error: limited };

  const parsed = parseIdList(formData.getAll('studentIds'), BULK_NOTIFY_CAP);
  if (parsed.error) return { error: parsed.error };
  const title = String(formData.get('title') || '').trim();
  const body = String(formData.get('body') || '').trim();
  const link = String(formData.get('link') || '').trim() || null;
  if (title.length < 3 || title.length > 160 || body.length < 10 || body.length > 1000) {
    return { error: 'Title must be 3–160 characters and message 10–1,000 characters.' };
  }
  if (
    link &&
    (link.length > 300 ||
      !link.startsWith('/') ||
      link.startsWith('//') ||
      link.includes('\\') ||
      /[\u0000-\u0020\u007f]/.test(link) ||
      sanitizeHref(link) !== link)
  ) {
    return { error: 'Link must be a single in-app path starting with "/" (no external or protocol-relative links in bulk messages).' };
  }

  const admin = await createAdminClient();
  let students;
  try {
    students = await activeStudents(admin, parsed.ids);
  } catch {
    return { error: 'Could not load the selected students.' };
  }
  if (students.length === 0) return { error: 'None of the selected accounts are active students.' };

  // 'announcement' category: students who turned announcement notifications
  // off are skipped (anti-spam), unlike admin/security notices.
  const batchId = randomUUID();
  const { notified } = await notifyUsers(students.map((s) => s.id), { title, body, link }, {
    category: 'announcement',
    eventKey: (uid) => `bulk-notify:${batchId}:${uid}`,
  });

  await writeAuditLog(caller.userId, 'bulk.notified', 'notification', batchId, {
    requested: parsed.ids.length,
    eligible: students.length,
    notified,
    title_length: title.length,
  }, { actorRole: caller.role });
  revalidatePath('/admin/bulk-actions');
  return {
    success: `In-app message sent to ${notified} of ${students.length} eligible students (announcement opt-outs are honoured). No email was sent.`,
  };
}

export async function importUsersCsvAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const modeRaw = String(formData.get('mode') || 'dry_run');
  const g = await guard('bulk.users_imported', { stepUp: modeRaw === 'invite' });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  // Whitelist the mode: an arbitrary mode string must not mint a fresh
  // rate-limit bucket (csv-import-<anything>) or fall through to dry-run.
  if (modeRaw !== 'dry_run' && modeRaw !== 'invite') return { error: 'Choose dry run or invite.' };
  const mode = modeRaw;
  const limited = await rate(caller, 'bulk.users_imported', `csv-import-${mode}`, mode === 'invite' ? 5 : 20, 3600);
  if (limited) return { error: limited };

  const csvText = String(formData.get('csvText') || '');
  if (!csvText.trim()) return { error: 'Paste CSV content first (header: email,full_name,phone).' };
  const { rows, errors } = parseUserImportCsv(csvText);
  if (errors.length > 0) {
    return { error: `CSV check failed: ${errors.slice(0, 10).join(' ')}${errors.length > 10 ? ` (+${errors.length - 10} more)` : ''}` };
  }
  if (rows.length === 0) return { error: 'No valid rows found.' };
  for (const row of rows) {
    if (row.phone && !isValidPhone(row.phone)) {
      return { error: `Line ${row.line}: invalid phone number.` };
    }
  }

  const admin = await createAdminClient();
  // Existing-account check, case-insensitive per row (profiles.email has no
  // unique index, so duplicates are possible: limit(2), never maybeSingle —
  // maybeSingle ERRORS on duplicates and a swallowed error would treat an
  // existing privileged account as "new"). Fail closed on any lookup error:
  // inviting on an unknown existing-account state is how staff/inactive
  // profiles get overwritten.
  const existingEmails: string[] = [];
  for (const row of rows) {
    const { data, error } = await admin
      .from('profiles')
      .select('id')
      .ilike('email', escapeLike(row.email))
      .limit(2);
    if (error) return { error: 'Could not verify existing accounts, so nothing was imported. Try again.' };
    if ((data || []).length > 0) existingEmails.push(row.email);
  }
  const newRows = rows.filter((r) => !existingEmails.includes(r.email));

  if (mode !== 'invite') {
    await writeAuditLog(caller.userId, 'bulk.users_imported', 'profile', undefined, {
      mode: 'dry_run', rows: rows.length, existing: existingEmails.length, would_invite: newRows.length,
    }, { actorRole: caller.role });
    return {
      success: `Dry run only — nothing sent. ${rows.length} valid row(s): ${newRows.length} would be invited as students, ${existingEmails.length} already have accounts${existingEmails.length ? ` (${existingEmails.slice(0, 5).join(', ')})` : ''}.`,
    };
  }

  const appUrlRaw = (process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com').trim().replace(/\/+$/, '');
  let appUrl: string;
  try {
    const parsedUrl = new URL(appUrlRaw);
    if (!['https:', 'http:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
      return { error: 'App URL is misconfigured, so invites were not sent.' };
    }
    appUrl = parsedUrl.toString().replace(/\/+$/, '');
  } catch {
    return { error: 'App URL is misconfigured, so invites were not sent.' };
  }
  let invited = 0;
  const failures: string[] = [];
  for (const row of newRows) {
    const { data, error } = await admin.auth.admin.inviteUserByEmail(row.email, {
      data: { full_name: row.fullName || undefined },
      redirectTo: `${appUrl}/api/auth/callback`,
    });
    if (error || !data?.user?.id) {
      failures.push(`${row.email}: ${error?.message || 'invite failed'}`);
      continue;
    }
    if ((data.user.email || '').toLowerCase() !== row.email) {
      failures.push(`${row.email}: invite returned a different account, left untouched`);
      continue;
    }
    // Never overwrite an existing privileged/inactive profile, and never
    // blind-upsert: a concurrent staff invite/promotion between the check
    // above and a blind upsert would be silently demoted to student (or an
    // inactive account reactivated, email_verified reset). Existing plain
    // student rows get a CAS update of name/phone only; new rows are
    // INSERT-only, with a conflict re-read.
    const { data: profile, error: profileFetchError } = await admin
      .from('profiles')
      .select('id, role, is_active')
      .eq('id', data.user.id)
      .maybeSingle();
    if (profileFetchError) {
      failures.push(`${row.email}: invited but profile check failed, left untouched`);
      continue;
    }
    if (profile && (profile.role !== 'student' || profile.is_active === false)) {
      failures.push(`${row.email}: existing ${profile.role} account, left untouched`);
      continue;
    }
    let profileError: { code?: string } | null = null;
    if (profile) {
      // Only overwrite fields the CSV actually supplies — a blank cell
      // must not erase an existing student's name/phone.
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (row.fullName) patch.full_name = row.fullName;
      if (row.phone) patch.phone = row.phone;
      const { data: updatedProfile, error } = await admin
        .from('profiles')
        .update(patch)
        .eq('id', data.user.id)
        .eq('role', 'student')
        .eq('is_active', true)
        .select('id')
        .maybeSingle();
      profileError = error || (updatedProfile ? null : { code: 'CAS_MISS' });
    } else {
      const { error } = await admin.from('profiles').insert({
        id: data.user.id,
        email: row.email,
        full_name: row.fullName || null,
        phone: row.phone,
        role: 'student',
        is_active: true,
        email_verified: false,
        updated_at: new Date().toISOString(),
      });
      if (error?.code === '23505') {
        // Row appeared concurrently (e.g. auth trigger / staff invite):
        // accept only if it is still a plain active student.
        const { data: raced } = await admin
          .from('profiles')
          .select('id, role, is_active')
          .eq('id', data.user.id)
          .maybeSingle();
        profileError = raced && raced.role === 'student' && raced.is_active !== false ? null : error;
      } else {
        profileError = error;
      }
    }
    if (profileError) {
      failures.push(`${row.email}: invited but profile save failed`);
      continue;
    }
    invited++;
  }

  await writeAuditLog(caller.userId, 'bulk.users_imported', 'profile', undefined, {
    mode: 'invite', rows: rows.length, invited, existing: existingEmails.length, failed: failures.length,
  }, { actorRole: caller.role, outcome: failures.length ? 'failure' : 'success' });
  revalidatePath('/admin/bulk-actions');
  revalidatePath('/admin/students');
  return {
    success: `Invited ${invited} new student(s). ${existingEmails.length} already had accounts.${failures.length ? ` Failures: ${failures.slice(0, 5).join('; ')}` : ''}`,
  };
}

// =============================================================================
// 3. EMAIL BROADCAST — draft + test only, live send hard-blocked
// =============================================================================

async function countBroadcastRecipients(
  admin: AdminClient,
  segment: BroadcastSegment,
  courseId: string | null
): Promise<{ count: number; capped: boolean } | { error: string }> {
  // Paginate: a single .limit(5001) can be silently capped by the
  // PostgREST max-rows setting (often 1000), understating the segment.
  const optedInIds: string[] = [];
  for (let from = 0; from <= BROADCAST_SCAN_CAP; from += 1000) {
    const { data: prefs, error } = await admin
      .from('notification_preferences')
      .select('user_id')
      .eq('email_broadcast_opt_in', true)
      .order('user_id')
      .range(from, Math.min(from + 999, BROADCAST_SCAN_CAP));
    if (error) return { error: isMissingSchemaError(error) ? MIGRATION_HINT : 'Could not count opted-in students.' };
    optedInIds.push(...(prefs || []).map((p) => p.user_id as string));
    if (!prefs || prefs.length < 1000) break;
  }
  const capped = optedInIds.length > BROADCAST_SCAN_CAP;
  const scanIds = optedInIds.slice(0, BROADCAST_SCAN_CAP);
  if (scanIds.length === 0) return { count: 0, capped };

  // Chunked .in() lookups: thousands of UUIDs in one PostgREST URL can
  // exceed request-line limits and fail the whole count.
  const eligibleIds: string[] = [];
  for (let i = 0; i < scanIds.length; i += 500) {
    const { data: students, error: studentError } = await admin
      .from('profiles')
      .select('id')
      .in('id', scanIds.slice(i, i + 500))
      .eq('role', 'student')
      .eq('is_active', true);
    if (studentError) return { error: 'Could not count opted-in students.' };
    eligibleIds.push(...(students || []).map((s) => s.id as string));
  }
  let eligible = new Set(eligibleIds);

  if (segment === 'course_enrolled') {
    if (!courseId) return { error: 'Choose a course for this segment.' };
    const enrolledIds: string[] = [];
    const eligibleList = [...eligible];
    for (let i = 0; i < eligibleList.length; i += 500) {
      const { data: enrolments, error: enrolError } = await admin
        .from('enrolments')
        .select('student_id')
        .eq('course_id', courseId)
        .eq('is_active', true)
        .or(notExpiredFilter())
        .in('student_id', eligibleList.slice(i, i + 500));
      if (enrolError) return { error: 'Could not count course segment.' };
      enrolledIds.push(...(enrolments || []).map((e) => e.student_id as string));
    }
    eligible = new Set(enrolledIds);
  }
  return { count: eligible.size, capped };
}

export async function saveBroadcastDraftAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('broadcast.draft_saved');
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'broadcast.draft_saved', 'broadcast-draft', 20, 3600);
  if (limited) return { error: limited };

  const subject = String(formData.get('subject') || '').trim();
  const body = String(formData.get('body') || '').trim();
  const segment = String(formData.get('segmentType') || 'opted_in_all') as BroadcastSegment;
  const courseIdRaw = String(formData.get('segmentCourseId') || '').trim();
  if (subject.length < 3 || subject.length > 160) return { error: 'Subject must be 3–160 characters.' };
  if (body.length < 10 || body.length > 10000) return { error: 'Body must be between 10 and 10,000 characters.' };
  if (!['opted_in_all', 'course_enrolled'].includes(segment)) return { error: 'Choose a valid segment.' };
  const courseId = segment === 'course_enrolled' ? courseIdRaw : null;
  if (segment === 'course_enrolled' && !isUuid(courseId)) return { error: 'Choose a course for this segment.' };

  const admin = await createAdminClient();
  if (segment === 'course_enrolled' && courseId) {
    const { data: segmentCourse, error: segmentCourseError } = await admin
      .from('courses')
      .select('id')
      .eq('id', courseId)
      .maybeSingle();
    if (segmentCourseError || !segmentCourse) return { error: 'That segment course no longer exists.' };
  }
  const counted = await countBroadcastRecipients(admin, segment, courseId);
  if ('error' in counted) return { error: counted.error };

  const { data: draft, error } = await admin
    .from('email_broadcasts')
    .insert({
      created_by: caller.userId,
      subject,
      body_text: body,
      segment_type: segment,
      segment_course_id: courseId,
      status: 'draft',
      recipient_count: counted.count,
    })
    .select('id')
    .single();
  if (error || !draft) {
    return { error: isMissingSchemaError(error) ? MIGRATION_HINT : 'Could not save the broadcast draft.' };
  }

  await writeAuditLog(caller.userId, 'broadcast.draft_saved', 'email_broadcast', draft.id, {
    segment, recipient_count: counted.count, capped: counted.capped,
  }, { actorRole: caller.role });
  revalidatePath('/admin/broadcasts');
  return {
    success: `Draft saved. Segment currently matches ${counted.count}${counted.capped ? '+' : ''} opted-in student(s). No email was sent — use "Send test to me" to preview.`,
  };
}

export async function sendBroadcastTestAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('broadcast.test_sent', { stepUp: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'broadcast.test_sent', 'broadcast-test', 5, 3600);
  if (limited) return { error: limited };

  const id = String(formData.get('id') || '');
  if (!isUuid(id)) return { error: 'Invalid broadcast.' };
  // Test recipient is ALWAYS the signed-in admin's own auth email — there is
  // deliberately no form field for it, so a test can never reach students.
  const to = normalizeAndValidateEmail(caller.email || '');
  if (!to) return { error: 'Your account email is not valid, so the test cannot be sent.' };

  const admin = await createAdminClient();
  const { data: draft, error } = await admin
    .from('email_broadcasts')
    .select('id, subject, body_text, segment_type, segment_course_id, status')
    .eq('id', id)
    .maybeSingle();
  if (error) return { error: isMissingSchemaError(error) ? MIGRATION_HINT : 'Could not load the draft.' };
  if (!draft) return { error: 'That draft no longer exists.' };
  if (!['draft', 'test_sent'].includes(draft.status)) {
    return { error: `This broadcast is ${draft.status}; tests are only for drafts.` };
  }

  const counted = await countBroadcastRecipients(admin, draft.segment_type as BroadcastSegment, draft.segment_course_id);
  const recipientNote = 'error' in counted ? 'unknown' : String(counted.count);

  const html = `${paragraphsToHtml(draft.body_text)}<hr/><p style="color:#64748b;font-size:12px">TEST SEND to ${escapeHtml(to)} only. Segment "${escapeHtml(draft.segment_type)}" currently matches ${recipientNote} opted-in student(s); none of them received this. Live sending is disabled until opt-in proof, a working unsubscribe link, provider limits and founder approval are in place.</p>`;
  const sent = await sendEmail({
    to,
    subject: `[TEST] ${draft.subject}`,
    html,
    replyTo: 'academy@jpsmartsolutions.com',
    idempotencyKey: `broadcast-test:${id}:${Date.now()}`,
  });
  if (!sent.success) {
    await writeAuditLog(caller.userId, 'broadcast.test_sent', 'email_broadcast', id, { reason: 'email_failed' }, { outcome: 'failure', actorRole: caller.role });
    return { error: `Test email failed: ${sent.error}` };
  }

  const { data: testLogged, error: testLogError } = await admin
    .from('email_broadcasts')
    .update({
      status: 'test_sent',
      test_recipient: to,
      test_sent_at: new Date().toISOString(),
      ...('error' in counted ? {} : { recipient_count: counted.count }),
    })
    .eq('id', id)
    .in('status', ['draft', 'test_sent'])
    .select('id')
    .maybeSingle();
  if (testLogError || !testLogged) {
    await writeAuditLog(caller.userId, 'broadcast.test_sent', 'email_broadcast', id, { reason: 'test_sent_log_failed' }, { outcome: 'failure', actorRole: caller.role });
    return { error: `Test email was sent to ${to} only, but saving the test log failed. No students were emailed.` };
  }
  await writeAuditLog(caller.userId, 'broadcast.test_sent', 'email_broadcast', id, {
    test_recipient: to, segment: draft.segment_type,
  }, { actorRole: caller.role });
  revalidatePath('/admin/broadcasts');
  return { success: `Test sent to ${to} only. No students were emailed.` };
}

export async function requestBroadcastLiveSendAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('broadcast.live_send_blocked', { stepUp: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'broadcast.live_send_blocked', 'broadcast-live-blocked', 5, 3600);
  if (limited) return { error: limited };
  const id = String(formData.get('id') || '');
  // Hard block by design (Item 5 scope): no env flag can enable this. A
  // future live-send change must add the unsubscribe endpoint, suppression
  // handling, provider rate/batch limits and founder approval first.
  await writeAuditLog(caller.userId, 'broadcast.live_send_blocked', 'email_broadcast', isUuid(id) ? id : undefined, {
    reason: 'live_send_disabled_by_design',
  }, { outcome: 'denied', actorRole: caller.role });
  return {
    error:
      'Live broadcast sending is disabled. Drafts and test sends to yourself only, until opt-in proof, a working unsubscribe link, provider limits and founder approval are in place.',
  };
}

// =============================================================================
// 4. ASSIGNMENTS GRADING
// =============================================================================

export async function createAssignmentAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('assignment.created', { instructor: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'assignment.created', 'assignment-create', 30, 3600);
  if (limited) return { error: limited };

  const courseId = String(formData.get('courseId') || '');
  const title = String(formData.get('title') || '').trim();
  const descriptionRaw = String(formData.get('description') || '').trim();
  const description = descriptionRaw || null;
  const deadlineRaw = String(formData.get('deadline') || '').trim();
  const maxMarksRaw = String(formData.get('maxMarks') || '').trim();
  const publish = formData.get('publish') === 'on';
  if (!isUuid(courseId)) return { error: 'Choose a course.' };
  if (title.length < 3 || title.length > 200) return { error: 'Title must be 3–200 characters.' };
  if (descriptionRaw.length > 5000) return { error: 'Description is too long (maximum 5,000 characters).' };
  if (maxMarksRaw && !/^\d+$/.test(maxMarksRaw)) {
    return { error: 'Maximum marks must be a whole number between 1 and 999.' };
  }
  const maxMarks = maxMarksRaw ? Number(maxMarksRaw) : null;
  // 999, not 1000: marks_awarded is NUMERIC(5,2), ceiling 999.99.
  if (maxMarks !== null && (maxMarks < 1 || maxMarks > 999)) {
    return { error: 'Maximum marks must be a whole number between 1 and 999.' };
  }
  let deadline: string | null = null;
  if (deadlineRaw) {
    const parsed = new Date(deadlineRaw);
    if (Number.isNaN(parsed.getTime())) return { error: 'Deadline is not a valid date.' };
    deadline = parsed.toISOString();
  }

  const admin = await createAdminClient();
  const { data: course, error: courseError } = await admin.from('courses').select('id, title, instructor_id, status').eq('id', courseId).maybeSingle();
  if (courseError) return { error: 'Could not load the course.' };
  if (!course) return { error: 'That course no longer exists.' };
  if (course.status === 'archived') return { error: 'Assignments cannot be created for an archived course.' };
  if (publish && deadline && new Date(deadline).getTime() <= Date.now()) {
    return { error: 'A published assignment needs a future deadline (or save it as a draft).' };
  }
  if (caller.role === 'instructor' && course.instructor_id !== caller.userId) {
    await writeAuditLog(caller.userId, 'assignment.created', 'course', courseId, { reason: 'not_own_course' }, { outcome: 'denied', actorRole: caller.role });
    return { error: 'Instructors can only create assignments for their own courses.' };
  }

  const { data: settings, error: settingsError } = await admin.from('platform_settings').select('assignments_enabled').eq('id', 1).maybeSingle();
  if (settingsError && publish) return { error: 'Could not verify assignments are enabled, so nothing was published.' };
  if (publish && settings?.assignments_enabled !== true) {
    return { error: 'Assignments are disabled in Feature Settings. Save as a draft, or enable assignments first (Super Admin).' };
  }

  const { data: created, error } = await admin
    .from('assignments')
    .insert({
      course_id: courseId,
      title,
      description,
      deadline,
      max_marks: maxMarks,
      is_published: publish,
    })
    .select('id')
    .single();
  if (error || !created) return { error: 'Could not create the assignment.' };

  await writeAuditLog(caller.userId, 'assignment.created', 'assignment', created.id, {
    course_id: courseId, published: publish, max_marks: maxMarks,
  }, { actorRole: caller.role });
  revalidatePath('/admin/assignments');
  revalidatePath('/instructor/assignments');
  return { success: `Assignment "${title}" ${publish ? 'published' : 'saved as draft'} for ${course.title}.` };
}

export async function gradeSubmissionAction(
  _prev: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  const g = await guard('assignment.graded', { instructor: true });
  if ('error' in g) return { error: g.error };
  const { caller } = g;
  const limited = await rate(caller, 'assignment.graded', 'grade', 120, 3600);
  if (limited) return { error: limited };

  const submissionId = String(formData.get('submissionId') || '');
  const feedback = String(formData.get('feedback') || '').trim();
  if (!isUuid(submissionId)) return { error: 'Invalid submission.' };

  const admin = await createAdminClient();
  const { data: submission, error } = await admin
    .from('assignment_submissions')
    .select('id, assignment_id, student_id, status, marks_awarded, feedback, reviewed_at')
    .eq('id', submissionId)
    .maybeSingle();
  if (error) return { error: 'Could not load the submission.' };
  if (!submission) return { error: 'That submission no longer exists.' };

  const { data: assignment } = await admin
    .from('assignments')
    .select('id, course_id, title, max_marks')
    .eq('id', submission.assignment_id)
    .maybeSingle();
  if (!assignment) return { error: 'The assignment for this submission no longer exists.' };
  const { data: course } = await admin
    .from('courses')
    .select('id, title, instructor_id')
    .eq('id', assignment.course_id)
    .maybeSingle();
  if (!course) return { error: 'The course for this assignment no longer exists.' };
  if (caller.role === 'instructor' && course.instructor_id !== caller.userId) {
    await writeAuditLog(caller.userId, 'assignment.graded', 'assignment_submission', submissionId, { reason: 'not_own_course' }, { outcome: 'denied', actorRole: caller.role });
    return { error: 'Instructors can only grade submissions for their own courses.' };
  }

  const validated = validateGrade({
    marksRaw: formData.get('marks'),
    maxMarks: assignment.max_marks,
    status: String(formData.get('status') || ''),
    feedback,
  });
  if (!validated.ok) return { error: validated.error };
  const isRegrade = submission.reviewed_at != null;
  const marksChanged = Number(submission.marks_awarded) !== validated.marks;
  const statusChanged = submission.status !== validated.status;
  // Blank feedback on a regrade preserves the existing feedback instead of
  // erasing the student's only explanation.
  const effectiveFeedback = feedback || (isRegrade ? String(submission.feedback || '') : '');
  if (isRegrade && (marksChanged || statusChanged) && feedback.length < 10) {
    return { error: 'Changing an existing grade or outcome needs feedback explaining why (10+ characters).' };
  }
  if (
    isRegrade && !marksChanged && !statusChanged &&
    effectiveFeedback === String(submission.feedback || '')
  ) {
    // Idempotent retry / double-submit: no second notification, no audit noise.
    return { success: 'Grade already saved exactly as submitted — nothing changed, student not re-notified.' };
  }

  const reviewedAt = new Date().toISOString();
  // CAS on the reviewed_at we read, so two graders cannot silently
  // overwrite each other; the loser is told to reload.
  let update = admin
    .from('assignment_submissions')
    .update({
      status: validated.status,
      marks_awarded: validated.marks,
      feedback: effectiveFeedback || null,
      reviewed_at: reviewedAt,
      reviewed_by: caller.userId,
    })
    .eq('id', submissionId);
  update = submission.reviewed_at
    ? update.eq('reviewed_at', submission.reviewed_at)
    : update.is('reviewed_at', null);
  const { data: updated, error: updateError } = await update.select('id').maybeSingle();
  if (updateError) {
    return { error: isMissingSchemaError(updateError) ? MIGRATION_HINT : 'Could not save the grade.' };
  }
  if (!updated) {
    return { error: 'This submission was just graded by someone else. Reload to see the current grade before changing it.' };
  }

  await notifyUsers([submission.student_id], {
    title: `Assignment graded: ${assignment.title}`,
    body: `Your submission for "${assignment.title}" (${course.title}) was marked ${validated.marks}${assignment.max_marks ? `/${assignment.max_marks}` : ''} — ${validated.status.replace('_', ' ')}.${effectiveFeedback ? ` Feedback: ${effectiveFeedback.slice(0, 300)}` : ''}`,
    link: '/student/dashboard',
  }, { category: 'admin', eventKey: `grade:${submissionId}:${reviewedAt}` });

  await writeAuditLog(caller.userId, 'assignment.graded', 'assignment_submission', submissionId, {
    assignment_id: assignment.id,
    course_id: course.id,
    old_marks: submission.marks_awarded,
    new_marks: validated.marks,
    status: validated.status,
    regrade: isRegrade,
  }, { actorRole: caller.role });
  revalidatePath('/admin/assignments');
  revalidatePath('/instructor/assignments');
  return { success: `Grade saved: ${validated.marks}${assignment.max_marks ? `/${assignment.max_marks}` : ''} (${validated.status.replace('_', ' ')}). Student notified in-app.` };
}
