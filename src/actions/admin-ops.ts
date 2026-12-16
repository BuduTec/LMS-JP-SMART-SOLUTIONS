'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { requireRole, checkMfaAal2IfEnrolled } from '@/lib/roles';
import { writeAuditLog } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import { requireStepUp } from '@/lib/security';
import {
  normalizeAndValidateEmail,
  sendCertificateIssuedEmail,
  sendPaymentConfirmation,
} from '@/lib/email';
import { notifyUsers } from '@/lib/notifications';
import { logPaymentEvent } from '@/lib/payment-audit';
import {
  checkEligibility,
  classifyCertificateUniqueError,
  generateCertificateNumber,
  issueCertificate,
  revokeCertificate,
} from '@/lib/certificates';
import {
  canManageTargetUserRole,
  canToggleTargetUserActive,
  escapeLike,
  isLastSuperAdminDbError,
  isPrivilegedAdminRole,
  isValidPhone,
  isValidUuid,
  resolveServerRefundMinor,
  sanitizePostgrestSearch,
  VALID_USER_ROLES,
} from '@/lib/admin-ops-validation';
import type { FormActionState } from '@/actions/admin';
import type { UserRole } from '@/types';

const PAYSTACK_REFUND_URL = 'https://api.paystack.co/refund';
const PAYSTACK_TIMEOUT_MS = 15_000;
const REFUND_LOCK_STALE_MS = 120_000;
const MAX_CERT_NUMBER_RETRIES = 4;

function getAppUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com';
  return raw.trim().replace(/\/+$/, '');
}

async function countActiveSuperAdmins(
  adminSupabase: Awaited<ReturnType<typeof createAdminClient>>
): Promise<number> {
  const { count } = await adminSupabase
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'super_admin')
    .eq('is_active', true);
  return count ?? 0;
}

/**
 * Authoritative login email from Supabase Auth, NOT profiles.email.
 * profiles.email is a display/contact copy (and was user-editable via the
 * own-profile RLS policy); sending a password-reset/verification mail to it
 * can target a different account or silently no-op while reporting success.
 */
async function resolveAuthEmail(
  adminSupabase: Awaited<ReturnType<typeof createAdminClient>>,
  targetUserId: string
): Promise<string | null> {
  const { data, error } = await adminSupabase.auth.admin.getUserById(targetUserId);
  if (error || !data?.user?.email) return null;
  return data.user.email;
}

// =============================================================================
// OP 1: STAFF & USER MANAGEMENT
// =============================================================================

export async function inviteStaffAction(
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'staff.invited',
      'profile',
      undefined,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  const rate = await checkRateLimit(`admin:staff_invite:${caller.userId}`, 15, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'staff.invited',
      'profile',
      undefined,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: rate.message || 'Too many invites. Please wait and try again.' };
  }

  const email = normalizeAndValidateEmail(formData.get('email'));
  const fullName = String(formData.get('fullName') ?? '').trim();
  const phone = String(formData.get('phone') ?? '').trim() || null;
  const requestedRole = String(formData.get('role') ?? '').trim() as UserRole;

  if (!email) {
    return { error: 'Please provide a valid email address.' };
  }
  if (fullName.length < 2 || fullName.length > 120) {
    return { error: 'Full name must be between 2 and 120 characters.' };
  }
  if (phone && !isValidPhone(phone)) {
    return { error: 'Please enter a valid phone number (7–15 digits).' };
  }
  if (!['instructor', 'admin', 'super_admin'].includes(requestedRole)) {
    return { error: 'Staff invites can assign Instructor, Admin, or Super Admin roles only.' };
  }

  if (isPrivilegedAdminRole(requestedRole)) {
    if (caller.role !== 'super_admin') {
      await writeAuditLog(
        caller.userId,
        'staff.invited',
        'profile',
        undefined,
        { email, requested_role: requestedRole, reason: 'super_admin_required' },
        { outcome: 'denied', actorRole: caller.role }
      );
      return { error: 'Only a Super Admin can invite Admin or Super Admin users.' };
    }
  }

  // Any staff invite is a privilege grant (instructor included), so the
  // aal2-if-enrolled check applies to every requested role, not only
  // admin/super_admin — parity with updateUserRoleAction.
  const inviteAal = await checkMfaAal2IfEnrolled('inviting staff accounts');
  if (!inviteAal.ok) {
    await writeAuditLog(
      caller.userId,
      'staff.invited',
      'profile',
      undefined,
      { email, requested_role: requestedRole, reason: 'aal2_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: inviteAal.error };
  }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    await writeAuditLog(
      caller.userId,
      'staff.invited',
      'profile',
      undefined,
      { email, requested_role: requestedRole, reason: 'missing_service_role_key' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return {
      error:
        'Supabase service role credentials are not configured; cannot send staff invitations.',
    };
  }

  const adminSupabase = await createAdminClient();
  // Case-insensitive: profiles.email is not guaranteed lower-case (OAuth /
  // legacy rows), and an exact .eq miss would let the invite upsert below
  // overwrite an existing account's role/is_active.
  const { data: existingProfile } = await adminSupabase
    .from('profiles')
    .select('id, role')
    .ilike('email', escapeLike(email))
    .maybeSingle();

  if (existingProfile) {
    return {
      error: `An account for ${email} already exists (role: ${existingProfile.role}). Update their role directly in the directory below instead.`,
    };
  }

  const redirectTo = `${getAppUrl()}/api/auth/callback`;
  const { data: invited, error: inviteError } =
    await adminSupabase.auth.admin.inviteUserByEmail(email, {
      data: { full_name: fullName },
      redirectTo,
    });

  if (inviteError || !invited?.user?.id) {
    await writeAuditLog(
      caller.userId,
      'staff.invited',
      'profile',
      undefined,
      {
        email,
        requested_role: requestedRole,
        reason: inviteError?.message || 'invite_failed',
      },
      { outcome: 'failure', actorRole: caller.role }
    );
    return {
      error: inviteError?.message || 'Could not send staff invitation.',
    };
  }

  // inviteUserByEmail can return an existing unconfirmed auth user. Never
  // let the upsert overwrite an existing staff/inactive profile (role,
  // is_active, email_verified) — only a plain student row may be promoted.
  const { data: invitedProfile } = await adminSupabase
    .from('profiles')
    .select('id, role, is_active')
    .eq('id', invited.user.id)
    .maybeSingle();
  if (
    invitedProfile &&
    (invitedProfile.role !== 'student' || invitedProfile.is_active === false)
  ) {
    await writeAuditLog(
      caller.userId,
      'staff.invited',
      'profile',
      invited.user.id,
      { email, requested_role: requestedRole, reason: 'existing_profile_not_promotable' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error: `An account for ${email} already exists (role: ${invitedProfile.role}). Update their role directly in the directory below instead.`,
    };
  }

  const { error: profileError } = await adminSupabase.from('profiles').upsert(
    {
      id: invited.user.id,
      email,
      full_name: fullName,
      phone,
      role: requestedRole,
      is_active: true,
      email_verified: false,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'id' }
  );

  if (profileError) {
    await writeAuditLog(
      caller.userId,
      'staff.invited',
      'profile',
      invited.user.id,
      {
        email,
        requested_role: requestedRole,
        reason: profileError.message || 'profile_upsert_failed',
      },
      { outcome: 'failure', actorRole: caller.role }
    );
    return {
      error:
        profileError.message ||
        'Invitation sent, but initializing the staff profile failed.',
    };
  }

  await writeAuditLog(
    caller.userId,
    'staff.invited',
    'profile',
    invited.user.id,
    {
      email,
      full_name: fullName,
      role: requestedRole,
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/staff');
  revalidatePath('/admin/students');
  revalidatePath('/admin/dashboard');
  return {
    success: `Invitation sent to ${email} with the ${requestedRole} role.`,
  };
}

export async function updateUserRoleAction(
  targetUserId: string,
  nextRole: UserRole
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'user.role_updated',
      'profile',
      targetUserId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(targetUserId)) {
    return { error: 'Invalid user identifier.' };
  }
  if (!VALID_USER_ROLES.includes(nextRole)) {
    return { error: 'Invalid target role.' };
  }

  const aal = await checkMfaAal2IfEnrolled('modifying user roles');
  if (!aal.ok) {
    await writeAuditLog(
      caller.userId,
      'user.role_updated',
      'profile',
      targetUserId,
      { next_role: nextRole, reason: 'aal2_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: aal.error };
  }

  const adminSupabase = await createAdminClient();
  const { data: targetProfile } = await adminSupabase
    .from('profiles')
    .select('id, email, full_name, role, is_active')
    .eq('id', targetUserId)
    .maybeSingle();

  if (!targetProfile) {
    return { error: 'User profile not found.' };
  }

  const activeSuperAdmins = await countActiveSuperAdmins(adminSupabase);
  const guard = canManageTargetUserRole({
    callerRole: caller.role,
    targetCurrentRole: targetProfile.role,
    nextRole,
    isSelf: caller.userId === targetUserId,
    activeSuperAdminCount: activeSuperAdmins,
    targetIsActive: targetProfile.is_active !== false,
  });

  if (!guard.ok) {
    await writeAuditLog(
      caller.userId,
      'user.role_updated',
      'profile',
      targetUserId,
      {
        before: targetProfile.role,
        after: nextRole,
        reason: guard.error,
      },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: guard.error };
  }

  // Same-role no-op only AFTER the guard: a non-super admin must not get a
  // success response for touching an admin/super_admin target at all.
  if (targetProfile.role === nextRole) {
    return { success: `User already has the ${nextRole} role.` };
  }

  const { data: updatedRole, error } = await adminSupabase
    .from('profiles')
    .update({ role: nextRole, updated_at: new Date().toISOString() })
    .eq('id', targetUserId)
    .eq('role', targetProfile.role)
    .select('id')
    .maybeSingle();

  if (!error && !updatedRole) {
    return { error: 'User role changed concurrently. Refresh and try again.' };
  }
  if (error) {
    const isLastSuper = isLastSuperAdminDbError(error);
    await writeAuditLog(
      caller.userId,
      'user.role_updated',
      'profile',
      targetUserId,
      { reason: error.message || 'db_error' },
      { outcome: isLastSuper ? 'denied' : 'failure', actorRole: caller.role }
    );
    return {
      error: isLastSuper
        ? 'Cannot demote the last active Super Admin.'
        : error.message || 'Could not update user role.',
    };
  }

  await writeAuditLog(
    caller.userId,
    'user.role_updated',
    'profile',
    targetUserId,
    {
      target_email: targetProfile.email,
      changes: {
        role: { before: targetProfile.role, after: nextRole },
      },
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/staff');
  revalidatePath('/admin/students');
  revalidatePath(`/admin/students/${targetUserId}`);
  revalidatePath('/admin/courses');
  return {
    success: `Updated ${targetProfile.full_name || targetProfile.email} to ${nextRole}.`,
  };
}

export async function toggleUserActiveAction(
  targetUserId: string,
  nextActive: boolean
): Promise<FormActionState> {
  const auditAction = nextActive ? 'user.reactivated' : 'user.deactivated';
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      auditAction,
      'profile',
      targetUserId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(targetUserId)) {
    return { error: 'Invalid user identifier.' };
  }

  // Deactivation/reactivation is as sensitive as a role change (it can
  // lock out or restore a privileged account): same aal2-if-enrolled bar.
  const toggleAal = await checkMfaAal2IfEnrolled('changing account status');
  if (!toggleAal.ok) {
    await writeAuditLog(
      caller.userId,
      auditAction,
      'profile',
      targetUserId,
      { reason: 'aal2_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: toggleAal.error };
  }

  const adminSupabase = await createAdminClient();
  const { data: targetProfile } = await adminSupabase
    .from('profiles')
    .select('id, email, full_name, role, is_active')
    .eq('id', targetUserId)
    .maybeSingle();

  if (!targetProfile) {
    return { error: 'User profile not found.' };
  }

  const activeSuperAdmins = await countActiveSuperAdmins(adminSupabase);
  const guard = canToggleTargetUserActive({
    callerRole: caller.role,
    targetRole: targetProfile.role,
    isSelf: caller.userId === targetUserId,
    nextActive,
    activeSuperAdminCount: activeSuperAdmins,
    targetCurrentlyActive: targetProfile.is_active !== false,
  });

  if (!guard.ok) {
    await writeAuditLog(
      caller.userId,
      auditAction,
      'profile',
      targetUserId,
      { reason: guard.error },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: guard.error };
  }

  const { data: updatedActive, error } = await adminSupabase
    .from('profiles')
    .update({ is_active: nextActive, updated_at: new Date().toISOString() })
    .eq('id', targetUserId)
    .eq('role', targetProfile.role)
    .eq('is_active', targetProfile.is_active)
    .select('id')
    .maybeSingle();

  if (!error && !updatedActive) {
    return { error: 'Account changed concurrently. Refresh and try again.' };
  }
  if (error) {
    const isLastSuper = isLastSuperAdminDbError(error);
    await writeAuditLog(
      caller.userId,
      auditAction,
      'profile',
      targetUserId,
      { reason: error.message || 'db_error' },
      { outcome: isLastSuper ? 'denied' : 'failure', actorRole: caller.role }
    );
    return {
      error: isLastSuper
        ? 'Cannot deactivate the last active Super Admin.'
        : error.message || 'Could not update account status.',
    };
  }

  await writeAuditLog(
    caller.userId,
    auditAction,
    'profile',
    targetUserId,
    {
      target_email: targetProfile.email,
      changes: {
        is_active: { before: targetProfile.is_active, after: nextActive },
      },
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/staff');
  revalidatePath('/admin/students');
  revalidatePath(`/admin/students/${targetUserId}`);
  revalidatePath('/admin/dashboard');
  return {
    success: nextActive
      ? `Reactivated ${targetProfile.full_name || targetProfile.email}.`
      : `Deactivated ${targetProfile.full_name || targetProfile.email}.`,
  };
}

export async function assignCourseInstructorAction(
  courseId: string,
  rawInstructorId: string | null,
  syncInstructorName = true
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    // Privilege grant: an assigned instructor gains curriculum write +
    // student-PII read for the course, so require fresh step-up like
    // role changes do.
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'course.instructor_assigned',
      'course',
      courseId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(courseId)) {
    return { error: 'Invalid course identifier.' };
  }

  const instructorId = rawInstructorId?.trim() || null;
  if (instructorId !== null && !isValidUuid(instructorId)) {
    return { error: 'Invalid instructor identifier.' };
  }

  // Privilege grant (see step-up note above): same aal2-if-enrolled bar
  // as role changes.
  const assignAal = await checkMfaAal2IfEnrolled('assigning course instructors');
  if (!assignAal.ok) {
    await writeAuditLog(
      caller.userId,
      'course.instructor_assigned',
      'course',
      courseId,
      { reason: 'aal2_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: assignAal.error };
  }

  const adminSupabase = await createAdminClient();
  const { data: course } = await adminSupabase
    .from('courses')
    .select('id, title, instructor_id, instructor_name')
    .eq('id', courseId)
    .maybeSingle();

  if (!course) {
    return { error: 'Course not found.' };
  }

  let nextInstructorName = course.instructor_name;
  let assignedLabel = 'Unassigned';

  if (instructorId) {
    const { data: instructorProfile } = await adminSupabase
      .from('profiles')
      .select('id, full_name, email, role, is_active')
      .eq('id', instructorId)
      .maybeSingle();

    if (!instructorProfile) {
      return { error: 'Selected instructor profile was not found.' };
    }
    if (instructorProfile.is_active === false) {
      return { error: 'Cannot assign an inactive user as course instructor.' };
    }
    if (!['instructor', 'admin', 'super_admin'].includes(instructorProfile.role)) {
      return {
        error:
          'Only users with the Instructor, Admin, or Super Admin role can be assigned to a course.',
      };
    }

    assignedLabel =
      instructorProfile.full_name || instructorProfile.email || instructorId;
    if (syncInstructorName) {
      nextInstructorName = assignedLabel;
    }
  } else if (syncInstructorName) {
    nextInstructorName = null;
  }

  const { data: updatedCourse, error } = await adminSupabase
    .from('courses')
    .update({
      instructor_id: instructorId,
      instructor_name: nextInstructorName,
      updated_at: new Date().toISOString(),
    })
    .eq('id', courseId)
    .select('id')
    .maybeSingle();

  if (error || !updatedCourse) {
    await writeAuditLog(
      caller.userId,
      'course.instructor_assigned',
      'course',
      courseId,
      { reason: error?.message || 'course_not_found_race' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: error?.message || 'Course not found. Refresh and try again.' };
  }

  await writeAuditLog(
    caller.userId,
    'course.instructor_assigned',
    'course',
    courseId,
    {
      course_title: course.title,
      changes: {
        instructor_id: { before: course.instructor_id, after: instructorId },
        instructor_name: { before: course.instructor_name, after: nextInstructorName },
      },
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/staff');
  revalidatePath('/admin/courses');
  revalidatePath(`/admin/courses/${courseId}`);
  return {
    success: instructorId
      ? `Assigned ${assignedLabel} to "${course.title}".`
      : `Cleared instructor assignment for "${course.title}".`,
  };
}

export async function sendUserPasswordResetAction(
  targetUserId: string
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'user.password_reset_sent',
      'profile',
      targetUserId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(targetUserId)) {
    return { error: 'Invalid user identifier.' };
  }

  const rate = await checkRateLimit(`admin:pw_reset:${caller.userId}`, 15, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'user.password_reset_sent',
      'profile',
      targetUserId,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: rate.message || 'Too many requests. Please wait and try again.' };
  }

  const adminSupabase = await createAdminClient();
  const { data: targetProfile } = await adminSupabase
    .from('profiles')
    .select('id, email, full_name, role')
    .eq('id', targetUserId)
    .maybeSingle();

  if (!targetProfile?.email) {
    await writeAuditLog(
      caller.userId,
      'user.password_reset_sent',
      'profile',
      targetUserId,
      { reason: 'user_email_not_found' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'User email not found.' };
  }

  if (isPrivilegedAdminRole(targetProfile.role) && caller.role !== 'super_admin') {
    await writeAuditLog(
      caller.userId,
      'user.password_reset_sent',
      'profile',
      targetUserId,
      { reason: 'super_admin_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error: 'Only a Super Admin can trigger password resets for admin accounts.',
    };
  }

  const authEmail = await resolveAuthEmail(adminSupabase, targetUserId);
  if (!authEmail) {
    return { error: 'Auth account email not found for this user.' };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(authEmail, {
    redirectTo: `${getAppUrl()}/reset-password`,
  });

  if (error) {
    await writeAuditLog(
      caller.userId,
      'user.password_reset_sent',
      'profile',
      targetUserId,
      { email: authEmail, reason: error.message || 'reset_failed' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: error.message || 'Could not send password reset email.' };
  }

  await writeAuditLog(
    caller.userId,
    'user.password_reset_sent',
    'profile',
    targetUserId,
    { email: authEmail },
    { outcome: 'success', actorRole: caller.role }
  );

  return { success: `Password reset email dispatched to ${authEmail}.` };
}

export async function resendUserVerificationAction(
  targetUserId: string
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    // Parity with sendUserPasswordResetAction: triggering auth mail for
    // another account requires fresh step-up.
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'user.verification_resent',
      'profile',
      targetUserId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(targetUserId)) {
    return { error: 'Invalid user identifier.' };
  }

  const rate = await checkRateLimit(`admin:resend_verify:${caller.userId}`, 15, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'user.verification_resent',
      'profile',
      targetUserId,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: rate.message || 'Too many requests. Please wait and try again.' };
  }

  const adminSupabase = await createAdminClient();
  const { data: targetProfile } = await adminSupabase
    .from('profiles')
    .select('id, email, role, email_verified')
    .eq('id', targetUserId)
    .maybeSingle();

  if (!targetProfile?.email) {
    return { error: 'User email not found.' };
  }

  if (isPrivilegedAdminRole(targetProfile.role) && caller.role !== 'super_admin') {
    await writeAuditLog(
      caller.userId,
      'user.verification_resent',
      'profile',
      targetUserId,
      { reason: 'super_admin_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error: 'Only a Super Admin can resend verification for admin accounts.',
    };
  }

  const authEmail = await resolveAuthEmail(adminSupabase, targetUserId);
  if (!authEmail) {
    return { error: 'Auth account email not found for this user.' };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: authEmail,
    options: {
      emailRedirectTo: `${getAppUrl()}/api/auth/callback`,
    },
  });

  if (error) {
    await writeAuditLog(
      caller.userId,
      'user.verification_resent',
      'profile',
      targetUserId,
      { email: authEmail, reason: error.message || 'resend_failed' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: error.message || 'Could not resend verification email.' };
  }

  await writeAuditLog(
    caller.userId,
    'user.verification_resent',
    'profile',
    targetUserId,
    { email: authEmail },
    { outcome: 'success', actorRole: caller.role }
  );

  return { success: `Verification email resent to ${authEmail}.` };
}

export async function updateStudentProfileAction(
  targetUserId: string,
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
  } catch (err) {
    await writeAuditLog(
      null,
      'user.profile_updated',
      'profile',
      targetUserId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(targetUserId)) {
    return { error: 'Invalid user identifier.' };
  }

  const fullName = String(formData.get('fullName') ?? '').trim();
  const phone = String(formData.get('phone') ?? '').trim() || null;
  const bio = String(formData.get('bio') ?? '').trim() || null;

  if (fullName.length < 2 || fullName.length > 120) {
    return { error: 'Full name must be between 2 and 120 characters.' };
  }
  if (phone && !isValidPhone(phone)) {
    return { error: 'Please enter a valid phone number (7–15 digits).' };
  }
  if (bio && bio.length > 1000) {
    return { error: 'Bio must be 1,000 characters or fewer.' };
  }

  const adminSupabase = await createAdminClient();
  const { data: existing } = await adminSupabase
    .from('profiles')
    .select('id, email, full_name, phone, bio, role')
    .eq('id', targetUserId)
    .maybeSingle();

  if (!existing) {
    return { error: 'User profile not found.' };
  }

  if (isPrivilegedAdminRole(existing.role) && caller.role !== 'super_admin') {
    await writeAuditLog(
      caller.userId,
      'user.profile_updated',
      'profile',
      targetUserId,
      { reason: 'super_admin_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: 'Only a Super Admin can edit administrator profiles.' };
  }

  // eq(role) closes the race where the target is promoted to admin between
  // the guard above and this service-role write.
  const { data: updatedProfile, error } = await adminSupabase
    .from('profiles')
    .update({
      full_name: fullName,
      phone,
      bio,
      updated_at: new Date().toISOString(),
    })
    .eq('id', targetUserId)
    .eq('role', existing.role)
    .select('id')
    .maybeSingle();

  if (error || !updatedProfile) {
    await writeAuditLog(
      caller.userId,
      'user.profile_updated',
      'profile',
      targetUserId,
      { reason: error?.message || 'role_changed_concurrently' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: error?.message || 'User changed concurrently. Refresh and try again.' };
  }

  await writeAuditLog(
    caller.userId,
    'user.profile_updated',
    'profile',
    targetUserId,
    {
      email: existing.email,
      changes: {
        full_name: { before: existing.full_name, after: fullName },
        phone: { before: existing.phone, after: phone },
        bio: { before: existing.bio, after: bio },
      },
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/students');
  revalidatePath(`/admin/students/${targetUserId}`);
  revalidatePath('/admin/staff');
  return { success: 'Profile details updated.' };
}

// =============================================================================
// OP 3: PROGRESS / GRADEBOOK — ASSESSMENT ATTEMPT RESET
// =============================================================================

export async function resetAssessmentAttemptAction(
  attemptId: string,
  reasonInput?: string
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'assessment.attempt_reset',
      'assessment_attempt',
      attemptId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(attemptId)) {
    return { error: 'Invalid attempt identifier.' };
  }

  const rate = await checkRateLimit(`admin:attempt_reset:${caller.userId}`, 30, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'assessment.attempt_reset',
      'assessment_attempt',
      attemptId,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: rate.message || 'Too many resets. Please wait and try again.' };
  }

  const reason = (reasonInput || '').trim().slice(0, 300);
  if (reason.length < 3) {
    return { error: 'Please provide a reset reason (at least 3 characters).' };
  }

  const adminSupabase = await createAdminClient();
  const { data: attempt } = await adminSupabase
    .from('assessment_attempts')
    .select(
      'id, assessment_id, student_id, score, passed, started_at, submitted_at, assessment:assessments(title, course_id)'
    )
    .eq('id', attemptId)
    .maybeSingle();

  if (!attempt) {
    await writeAuditLog(
      caller.userId,
      'assessment.attempt_reset',
      'assessment_attempt',
      attemptId,
      { reason: 'attempt_not_found' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'Assessment attempt not found.' };
  }

  // Deleting the sole passing attempt behind a valid certificate would
  // leave the credential standing on a deleted result (and a failed retake
  // would not revoke it). Require revoking the certificate first, unless
  // another submitted passing attempt for this assessment remains.
  const resetCourseId = (
    attempt.assessment as unknown as { course_id?: string } | null
  )?.course_id;
  if (attempt.passed && attempt.submitted_at && resetCourseId) {
    const [{ data: validCert, error: certError }, { count: otherPasses, error: passError }] =
      await Promise.all([
        adminSupabase
          .from('certificates')
          .select('id, certificate_number')
          .eq('student_id', attempt.student_id)
          .eq('course_id', resetCourseId)
          .eq('is_valid', true)
          .is('revoked_at', null)
          .maybeSingle(),
        adminSupabase
          .from('assessment_attempts')
          .select('id', { count: 'exact', head: true })
          .eq('assessment_id', attempt.assessment_id)
          .eq('student_id', attempt.student_id)
          .eq('passed', true)
          .not('submitted_at', 'is', null)
          .neq('id', attemptId),
      ]);
    if (certError || passError) {
      return { error: 'Could not verify certificate impact. Please try again.' };
    }
    if (validCert && (otherPasses ?? 0) === 0) {
      await writeAuditLog(
        caller.userId,
        'assessment.attempt_reset',
        'assessment_attempt',
        attemptId,
        {
          student_id: attempt.student_id,
          certificate_number: validCert.certificate_number,
          reason: 'sole_pass_behind_valid_certificate',
        },
        { outcome: 'denied', actorRole: caller.role }
      );
      return {
        error: `This is the only passing attempt behind valid certificate ${validCert.certificate_number}. Revoke the certificate before resetting it.`,
      };
    }
  }

  let deleteQuery = adminSupabase
    .from('assessment_attempts')
    .delete({ count: 'exact' })
    .eq('id', attemptId);
  deleteQuery = attempt.submitted_at
    ? deleteQuery.eq('submitted_at', attempt.submitted_at)
    : deleteQuery.is('submitted_at', null);
  const { error, count: deletedCount } = await deleteQuery;
  if (!error && deletedCount !== 1) {
    return { error: 'Attempt changed concurrently. Refresh and try again.' };
  }

  if (error) {
    await writeAuditLog(
      caller.userId,
      'assessment.attempt_reset',
      'assessment_attempt',
      attemptId,
      { reason: error.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: error.message || 'Could not reset assessment attempt.' };
  }

  const assessmentInfo = attempt.assessment as unknown as {
    title?: string;
    course_id?: string;
  } | null;

  await writeAuditLog(
    caller.userId,
    'assessment.attempt_reset',
    'assessment_attempt',
    attemptId,
    {
      assessment_id: attempt.assessment_id,
      assessment_title: assessmentInfo?.title ?? null,
      student_id: attempt.student_id,
      previous_score: attempt.score,
      previous_passed: attempt.passed,
      submitted_at: attempt.submitted_at,
      reason,
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/progress');
  revalidatePath(`/admin/progress/attempts/${attemptId}`);
  revalidatePath('/admin/assessments');
  revalidatePath(`/admin/students/${attempt.student_id}`);
  revalidatePath(`/student/assessments/${attempt.assessment_id}`);
  return {
    success: `Reset attempt for ${assessmentInfo?.title || 'assessment'}. Student can retake it.`,
  };
}

// =============================================================================
// OP 4: PAYMENTS — RECEIPT RESEND & SERVER-VERIFIED REFUND
// =============================================================================

export async function resendPaymentReceiptAction(
  paymentId: string
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
  } catch (err) {
    await writeAuditLog(
      null,
      'payment.receipt_resent',
      'payment',
      paymentId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(paymentId)) {
    return { error: 'Invalid payment identifier.' };
  }

  const rate = await checkRateLimit(`admin:receipt_resend:${caller.userId}`, 20, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'payment.receipt_resent',
      'payment',
      paymentId,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: rate.message || 'Too many requests. Please wait and try again.' };
  }

  const adminSupabase = await createAdminClient();
  const { data: payment } = await adminSupabase
    .from('payments')
    .select(
      'id, student_id, course_id, payment_reference, amount, currency, status, metadata, is_test, created_at, student:profiles(email, full_name), course:courses(title)'
    )
    .eq('id', paymentId)
    .maybeSingle();

  if (!payment) {
    await writeAuditLog(
      caller.userId,
      'payment.receipt_resent',
      'payment',
      paymentId,
      { reason: 'payment_not_found' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'Payment record not found.' };
  }
  if (payment.status !== 'successful') {
    await writeAuditLog(
      caller.userId,
      'payment.receipt_resent',
      'payment',
      payment.id,
      { reference: payment.payment_reference, status: payment.status, reason: 'invalid_payment_status' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: 'Receipts can only be resent for successful payments.' };
  }

  const { isTestPayment: isTestReceiptPayment } = await import('@/lib/payments');
  if (
    isTestReceiptPayment(payment as { is_test?: boolean | null; metadata?: unknown; created_at?: string | null }) ||
    !Number.isFinite(Number(payment.amount)) ||
    Number(payment.amount) < 0 ||
    !['NGN', 'USD'].includes(String(payment.currency || '').toUpperCase())
  ) {
    return { error: 'Receipts cannot be resent for test payments or payments with an invalid amount/currency.' };
  }

  const student = payment.student as unknown as {
    email?: string | null;
    full_name?: string | null;
  } | null;
  const course = payment.course as unknown as { title?: string | null } | null;

  if (!student?.email) {
    await writeAuditLog(
      caller.userId,
      'payment.receipt_resent',
      'payment',
      payment.id,
      { reference: payment.payment_reference, reason: 'student_email_missing' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'Student email address is unavailable for this payment.' };
  }

  const studentName =
    student.full_name || student.email.split('@')[0] || 'Student';
  const courseTitle = course?.title || 'your course';

  const res = await sendPaymentConfirmation(
    student.email,
    studentName,
    courseTitle,
    Number(payment.amount),
    payment.payment_reference,
    payment.currency || 'NGN',
    {
      userId: payment.student_id,
      eventKey: `payment:${payment.id}:receipt_resend:${Date.now()}`,
    }
  );

  if (!res.success) {
    await writeAuditLog(
      caller.userId,
      'payment.receipt_resent',
      'payment',
      payment.id,
      {
        reference: payment.payment_reference,
        recipient: student.email,
        reason: res.error,
      },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: `Failed to resend receipt email: ${res.error}` };
  }

  await Promise.all([
    logPaymentEvent({
      event: 'receipt_resent',
      provider: 'resend',
      reference: payment.payment_reference,
      paymentId: payment.id,
      amountMinor: Math.round(Number(payment.amount) * 100),
      currency: payment.currency,
      actorId: caller.userId,
      details: { recipient: student.email, email_id: res.id },
    }),
    writeAuditLog(
      caller.userId,
      'payment.receipt_resent',
      'payment',
      payment.id,
      {
        reference: payment.payment_reference,
        recipient: student.email,
        email_id: res.id,
      },
      { outcome: 'success', actorRole: caller.role }
    ),
  ]);

  return { success: `Payment receipt resent to ${student.email}.` };
}

export async function refundPaymentAction(
  paymentId: string,
  reasonInput?: string
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'payment.refund_initiated',
      'payment',
      paymentId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(paymentId)) {
    return { error: 'Invalid payment identifier.' };
  }

  const aal = await checkMfaAal2IfEnrolled('issuing payment refunds');
  if (!aal.ok) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      paymentId,
      { reason: 'aal2_required' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: aal.error };
  }

  const rate = await checkRateLimit(`admin:refund:${caller.userId}`, 10, 600);
  if (!rate.allowed) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      paymentId,
      { reason: 'rate_limited' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: rate.message || 'Too many refund requests. Please wait and try again.' };
  }

  const reason =
    (reasonInput || '').trim().slice(0, 300) || 'Admin-initiated refund';

  const adminSupabase = await createAdminClient();
  const { data: payment } = await adminSupabase
    .from('payments')
    .select(
      'id, student_id, course_id, payment_reference, paystack_transaction_id, amount, currency, status, metadata, is_test, created_at, updated_at, course:courses(title)'
    )
    .eq('id', paymentId)
    .maybeSingle();

  if (!payment) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      paymentId,
      { reason: 'payment_not_found' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'Payment record not found.' };
  }

  const { isTestPayment } = await import('@/lib/payments');
  if (isTestPayment(payment as { is_test?: boolean | null; metadata?: unknown; created_at?: string | null })) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      payment.id,
      { reference: payment.payment_reference, reason: 'test_payment' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: 'Test payments cannot be refunded through the live refund action.' };
  }

  const serverAmount = resolveServerRefundMinor({
    status: payment.status,
    amount: payment.amount,
    currency: payment.currency,
    metadata: (payment.metadata as Record<string, unknown> | null) ?? null,
  });

  if (!serverAmount.ok) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      payment.id,
      { reference: payment.payment_reference, reason: serverAmount.error },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: serverAmount.error };
  }

  const baseMetadata =
    payment.metadata && typeof payment.metadata === 'object'
      ? ({ ...(payment.metadata as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  // Enforce atomic single-flight claim BEFORE calling Paystack so concurrent
  // admin clicks cannot trigger duplicate POST /refund API requests.
  const existingClaimId =
    typeof baseMetadata.refund_claim_id === 'string' ? baseMetadata.refund_claim_id : null;
  const existingClaimAtMs =
    typeof baseMetadata.refund_claim_at === 'string'
      ? Date.parse(baseMetadata.refund_claim_at)
      : Number.NaN;
  const existingClaimPhase =
    typeof baseMetadata.refund_claim_phase === 'string'
      ? baseMetadata.refund_claim_phase
      : null;
  // A claim that reached (or may have reached) the Paystack POST must never
  // be auto-taken-over: the outcome is ambiguous and a second POST could
  // double-refund. Only a pre-submission claim may go stale. Legacy claims
  // without a phase are ambiguous, so they also block pending reconciliation.
  const claimMayHaveReachedPaystack =
    Boolean(existingClaimId) && existingClaimPhase !== 'claimed';
  const claimIsActive =
    claimMayHaveReachedPaystack ||
    (Boolean(existingClaimId) &&
      (!Number.isFinite(existingClaimAtMs) ||
        Date.now() - existingClaimAtMs < REFUND_LOCK_STALE_MS));

  if (claimIsActive) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      payment.id,
      { reference: payment.payment_reference, reason: 'refund_in_progress' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error: claimMayHaveReachedPaystack
        ? 'A previous refund attempt for this payment may already have reached Paystack. Do not retry; reconcile this payment in Paystack first.'
        : 'A refund request for this payment is already in progress.',
    };
  }

  const claimId = randomUUID();
  const claimAt = new Date().toISOString();
  const claimedMetadata: Record<string, unknown> = {
    ...baseMetadata,
    refund_claim_id: claimId,
    refund_claim_at: claimAt,
    refund_claim_phase: 'claimed',
  };

  let lockQuery = adminSupabase
    .from('payments')
    .update({
      metadata: claimedMetadata,
      updated_at: claimAt,
    })
    .eq('id', payment.id)
    .eq('status', 'successful');

  if (existingClaimId) {
    lockQuery = lockQuery.eq('metadata->>refund_claim_id', existingClaimId);
  } else {
    lockQuery = lockQuery.is('metadata->>refund_claim_id', null);
  }

  const { data: lockRow, error: lockErr } = await lockQuery.select('id').maybeSingle();

  if (lockErr || !lockRow) {
    await writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      payment.id,
      {
        reference: payment.payment_reference,
        reason: lockErr?.message || 'concurrent_claim_or_status_changed',
      },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error:
        lockErr?.message ||
        'Payment status changed or another refund request is already in progress.',
    };
  }

  const rollbackRefundClaim = async (failureReason: string) => {
    const rollbackMeta: Record<string, unknown> = { ...baseMetadata };
    delete rollbackMeta.refund_claim_id;
    delete rollbackMeta.refund_claim_at;
    delete rollbackMeta.refund_claim_phase;
    delete rollbackMeta.refund_submitted_at;
    rollbackMeta.last_refund_error = failureReason.slice(0, 300);
    rollbackMeta.last_refund_failed_at = new Date().toISOString();

    const { data: releasedRow, error: releaseErr } = await adminSupabase
      .from('payments')
      .update({
        metadata: rollbackMeta,
        updated_at: new Date().toISOString(),
      })
      .eq('id', payment.id)
      .eq('status', 'successful')
      .eq('metadata->>refund_claim_id', claimId)
      .select('id')
      .maybeSingle();
    return !releaseErr && Boolean(releasedRow);
  };

  let paystackRefundRef: string | null = null;
  let paystackRefundStatus: string | null = null;

  if (!serverAmount.isZeroAmount) {
    const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secretKey) {
      await rollbackRefundClaim('missing_paystack_secret_key');
      await writeAuditLog(
        caller.userId,
        'payment.refund_failed',
        'payment',
        payment.id,
        { reference: payment.payment_reference, reason: 'missing_paystack_secret_key' },
        { outcome: 'failure', actorRole: caller.role }
      );
      return {
        error:
          'PAYSTACK_SECRET_KEY is not configured. Process refunds via Paystack dashboard or configure PAYSTACK_SECRET_KEY on the server.',
      };
    }

    if (secretKey.startsWith('sk_test_')) {
      await rollbackRefundClaim('test_key_for_live_refund');
      return { error: 'Paystack test key configured; live refunds are blocked. Configure the live key or refund in the Paystack dashboard.' };
    }
    const txRef = payment.paystack_transaction_id || payment.payment_reference;
    // Verify with Paystack immediately before refunding (amount/currency/status).
    try {
      const verifyController = new AbortController();
      const verifyTimeout = setTimeout(() => verifyController.abort(), PAYSTACK_TIMEOUT_MS);
      let verifyRes: Response;
      try {
        verifyRes = await fetch(
          `https://api.paystack.co/transaction/verify/${encodeURIComponent(payment.payment_reference)}`,
          { headers: { Authorization: `Bearer ${secretKey}` }, signal: verifyController.signal }
        );
      } finally {
        clearTimeout(verifyTimeout);
      }
      const verifyPayload: any = await verifyRes.json().catch(() => null);
      const vd = verifyPayload?.data;
      // The verified transaction must be THIS payment: refunding by
      // paystack_transaction_id after verifying only the reference would
      // refund a different transaction if the two ever diverged.
      const identityMatches =
        vd?.reference === payment.payment_reference &&
        (!payment.paystack_transaction_id ||
          String(vd?.id ?? '') === String(payment.paystack_transaction_id));
      if (!verifyRes.ok || verifyPayload?.status !== true || vd?.status !== 'success'
        || !identityMatches
        || vd?.amount !== serverAmount.amountMinor
        || String(vd?.currency || '').toUpperCase() !== serverAmount.currency) {
        await rollbackRefundClaim('paystack_verify_mismatch');
        return { error: 'Paystack verification does not match this payment amount/currency/status. Reconcile in Paystack before refunding.' };
      }
    } catch {
      await rollbackRefundClaim('paystack_verify_unreachable');
      return { error: 'Could not verify transaction with Paystack. Refund not attempted.' };
    }
    await logPaymentEvent({
      event: 'refund_initiated',
      provider: 'paystack',
      reference: payment.payment_reference,
      paymentId: payment.id,
      amountMinor: serverAmount.amountMinor,
      currency: serverAmount.currency,
      actorId: caller.userId,
      details: { transaction: txRef, reason, claim_id: claimId },
    });

    // Persist the point of no return BEFORE the POST. From here the claim
    // can never go stale/take over, even if this process dies mid-request.
    const { data: submittingRow, error: submittingErr } = await adminSupabase
      .from('payments')
      .update({
        metadata: {
          ...claimedMetadata,
          refund_claim_phase: 'paystack_submitting',
          refund_submitted_at: new Date().toISOString(),
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', payment.id)
      .eq('status', 'successful')
      .eq('metadata->>refund_claim_id', claimId)
      .select('id')
      .maybeSingle();
    if (submittingErr || !submittingRow) {
      // POST never happened; release our claim (guarded by claim id, so a
      // claim another admin now owns is untouched) instead of leaving it
      // to block retries until it goes stale.
      await rollbackRefundClaim('claim_changed_before_submission');
      return {
        error:
          'Refund claim changed before submission to Paystack. Refund not attempted; refresh and try again.',
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PAYSTACK_TIMEOUT_MS);

    try {
      const response = await fetch(PAYSTACK_REFUND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `refund:${payment.id}`,
        },
        body: JSON.stringify({
          transaction: txRef,
          amount: serverAmount.amountMinor,
          merchant_note: reason,
        }),
        signal: controller.signal,
      });

      const rawText = await response.text();
      let payload: Record<string, unknown> | null = null;
      try {
        payload = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
      } catch {
        payload = null;
      }

      if (!response.ok || payload?.status !== true) {
        const providerMsg =
          (payload && typeof payload.message === 'string' && payload.message) ||
          `Paystack returned HTTP ${response.status}`;
        // Only a definitive rejection may release the claim. 5xx, 408, 409,
        // or an unparseable 200 may mean the refund was created upstream;
        // releasing the claim there would allow a double refund on retry.
        const definitiveRejection =
          payload?.status === false &&
          ((response.status >= 200 && response.status < 300) ||
            (response.status >= 400 &&
              response.status < 500 &&
              response.status !== 408 &&
              response.status !== 409));

        const claimReleased = definitiveRejection
          ? await rollbackRefundClaim(providerMsg)
          : false;
        await Promise.all([
          logPaymentEvent({
            event: 'refund_failed',
            provider: 'paystack',
            reference: payment.payment_reference,
            paymentId: payment.id,
            amountMinor: serverAmount.amountMinor,
            currency: serverAmount.currency,
            actorId: caller.userId,
            details: {
              provider_message: providerMsg,
              http_status: response.status,
              claim_id: claimId,
            },
          }),
          writeAuditLog(
            caller.userId,
            'payment.refund_failed',
            'payment',
            payment.id,
            {
              reference: payment.payment_reference,
              amount_minor: serverAmount.amountMinor,
              currency: serverAmount.currency,
              reason: providerMsg,
            },
            { outcome: 'failure', actorRole: caller.role }
          ),
        ]);

        return {
          error:
            definitiveRejection && claimReleased
              ? `Paystack refund failed: ${providerMsg}`
              : definitiveRejection
                ? `Paystack refund failed (${providerMsg}), but the local refund claim could not be released. Do not retry; reconcile this payment first.`
                : `Paystack refund outcome unknown (${providerMsg}). Do not retry; reconcile this payment in Paystack first.`,
        };
      }

      const dataObj =
        payload.data && typeof payload.data === 'object'
          ? (payload.data as Record<string, unknown>)
          : null;
      // A 200/status:true envelope is not proof this payment was refunded
      // in full: a refund object reporting 'failed', or a different
      // amount/currency, must not mark the payment refunded and revoke
      // access. 'failed' is a definitive outcome (release the claim);
      // an amount/currency mismatch is ambiguous (keep the claim).
      const refundDataStatus =
        dataObj && typeof dataObj.status === 'string'
          ? dataObj.status.toLowerCase()
          : null;
      const refundDataAmountMismatch =
        dataObj !== null &&
        ((typeof dataObj.amount === 'number' &&
          dataObj.amount !== serverAmount.amountMinor) ||
          (typeof dataObj.currency === 'string' &&
            dataObj.currency.toUpperCase() !== serverAmount.currency));
      if (refundDataStatus === 'failed' || refundDataAmountMismatch) {
        const providerMsg =
          refundDataStatus === 'failed'
            ? 'Paystack reported the refund as failed'
            : 'Paystack refund amount/currency does not match this payment';
        const claimReleased =
          refundDataStatus === 'failed'
            ? await rollbackRefundClaim(providerMsg)
            : false;
        await Promise.all([
          logPaymentEvent({
            event: 'refund_failed',
            provider: 'paystack',
            reference: payment.payment_reference,
            paymentId: payment.id,
            amountMinor: serverAmount.amountMinor,
            currency: serverAmount.currency,
            actorId: caller.userId,
            details: { provider_message: providerMsg, claim_id: claimId },
          }),
          writeAuditLog(
            caller.userId,
            'payment.refund_failed',
            'payment',
            payment.id,
            {
              reference: payment.payment_reference,
              amount_minor: serverAmount.amountMinor,
              currency: serverAmount.currency,
              reason: providerMsg,
            },
            { outcome: 'failure', actorRole: caller.role }
          ),
        ]);
        return {
          error:
            refundDataStatus === 'failed' && claimReleased
              ? `Paystack refund failed: ${providerMsg}.`
              : `Paystack refund outcome unknown (${providerMsg}). Do not retry; reconcile this payment in Paystack first.`,
        };
      }
      paystackRefundRef =
        (dataObj && typeof dataObj.id === 'number' && String(dataObj.id)) ||
        (dataObj && typeof dataObj.refund_reference === 'string'
          ? dataObj.refund_reference
          : null);
      paystackRefundStatus =
        dataObj && typeof dataObj.status === 'string' ? dataObj.status : 'pending';
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Paystack refund request timed out'
          : err instanceof Error
            ? err.message
            : 'Paystack refund network error';

      // Ambiguous outcome: keep claim so retry cannot double-refund; reconcile in Paystack.
      await Promise.all([
        logPaymentEvent({
          event: 'refund_failed',
          provider: 'paystack',
          reference: payment.payment_reference,
          paymentId: payment.id,
          amountMinor: serverAmount.amountMinor,
          currency: serverAmount.currency,
          actorId: caller.userId,
          details: { error: msg, claim_id: claimId },
        }),
        writeAuditLog(
          caller.userId,
          'payment.refund_failed',
          'payment',
          payment.id,
          {
            reference: payment.payment_reference,
            amount_minor: serverAmount.amountMinor,
            currency: serverAmount.currency,
            reason: msg,
          },
          { outcome: 'failure', actorRole: caller.role }
        ),
      ]);
      return { error: `Paystack refund outcome unknown (${msg}). Do not retry; reconcile this payment in Paystack first.` };
    } finally {
      clearTimeout(timeout);
    }
  }

  const nowIso = new Date().toISOString();
  const finalMetadata: Record<string, unknown> = { ...baseMetadata };
  delete finalMetadata.refund_claim_id;
  delete finalMetadata.refund_claim_at;
  delete finalMetadata.refund_claim_phase;
  delete finalMetadata.refund_submitted_at;
  finalMetadata.refund = {
    amount_minor: serverAmount.amountMinor,
    currency: serverAmount.currency,
    reason,
    refunded_by: caller.userId,
    refunded_at: nowIso,
    paystack_refund_reference: paystackRefundRef,
    paystack_refund_status: paystackRefundStatus,
    claim_id: claimId,
  };

  const { data: claimedRefund, error: updateErr } = await adminSupabase
    .from('payments')
    .update({
      status: 'refunded',
      updated_at: nowIso,
      metadata: finalMetadata,
    })
    .eq('id', payment.id)
    .eq('status', 'successful')
    .eq('metadata->>refund_claim_id', claimId)
    .select('id')
    .maybeSingle();

  if (updateErr || !claimedRefund) {
    const dbMsg =
      updateErr?.message ||
      'Payment status or claim changed concurrently before finalizing refund update.';
    await Promise.all([
      logPaymentEvent({
        event: 'refund_failed',
        provider: serverAmount.isZeroAmount ? 'internal' : 'paystack',
        reference: payment.payment_reference,
        paymentId: payment.id,
        amountMinor: serverAmount.amountMinor,
        currency: serverAmount.currency,
        actorId: caller.userId,
        details: { error: dbMsg, claim_id: claimId },
      }),
      writeAuditLog(
        caller.userId,
        'payment.refund_failed',
        'payment',
        payment.id,
        { reference: payment.payment_reference, reason: dbMsg },
        { outcome: 'failure', actorRole: caller.role }
      ),
    ]);
    return { error: `Refund was accepted by Paystack but local update failed (${dbMsg}). Do not retry; reconcile manually.` };
  }

  // A duplicate/second successful payment for the same course means access
  // was also paid for separately: refunding this one must not revoke the
  // enrolment or certificates the other payment still covers.
  const { data: otherSuccessful, error: otherSuccessfulErr } = await adminSupabase
    .from('payments')
    .select('id, is_test, metadata, created_at')
    .eq('student_id', payment.student_id)
    .eq('course_id', payment.course_id)
    .eq('status', 'successful')
    .eq('is_test', false)
    .neq('id', payment.id)
    .limit(100);
  // is_test=false alone is not the test-payment rule used above: a
  // pre-cutoff or metadata-flagged test payment must not keep access
  // alive after the real payment is refunded.
  const accessCoveredByOtherPayment = (otherSuccessful || []).some(
    (row) =>
      !isTestPayment(
        row as { is_test?: boolean | null; metadata?: unknown; created_at?: string | null }
      )
  );

  // Deactivate associated enrolment & revoke valid certificates for that course
  const [enrolRes, certRes] =
    accessCoveredByOtherPayment || otherSuccessfulErr
      ? [{ error: otherSuccessfulErr ?? null }, { error: null }]
      : await Promise.all([
    adminSupabase
      .from('enrolments')
      .update({ is_active: false })
      .or(
        `payment_id.eq.${payment.id},and(student_id.eq.${payment.student_id},course_id.eq.${payment.course_id},payment_id.is.null)`
      ),
    adminSupabase
      .from('certificates')
      .update({
        is_valid: false,
        revoked_at: nowIso,
        revocation_reason: `Payment refunded (${reason})`,
      })
      .eq('student_id', payment.student_id)
      .eq('course_id', payment.course_id)
        .eq('is_valid', true),
        ]);

  const revokeErrors = [enrolRes.error, certRes.error].filter(Boolean);
  const courseTitle =
    (payment.course as unknown as { title?: string } | null)?.title || 'your course';

  await Promise.all([
    notifyUsers(
      [payment.student_id],
      {
        title: 'Payment Refunded',
        body: accessCoveredByOtherPayment
          ? `Your payment (${payment.payment_reference}) for "${courseTitle}" has been refunded. Your course access remains active under your other payment.`
          : revokeErrors.length
            ? `Your payment (${payment.payment_reference}) for "${courseTitle}" has been refunded.`
            : `Your payment (${payment.payment_reference}) for "${courseTitle}" has been refunded and course access deactivated.`,
        link: '/student/courses',
      },
      { category: 'admin', eventKey: `payment:${payment.id}:refunded` }
    ),
    logPaymentEvent({
      event: 'refunded',
      provider: serverAmount.isZeroAmount ? 'internal' : 'paystack',
      reference: payment.payment_reference,
      paymentId: payment.id,
      amountMinor: serverAmount.amountMinor,
      currency: serverAmount.currency,
      actorId: caller.userId,
      details: {
        reason,
        paystack_refund_reference: paystackRefundRef,
        paystack_refund_status: paystackRefundStatus,
      },
    }),
    writeAuditLog(
      caller.userId,
      'payment.refund_initiated',
      'payment',
      payment.id,
      {
        reference: payment.payment_reference,
        student_id: payment.student_id,
        course_id: payment.course_id,
        amount_minor: serverAmount.amountMinor,
        currency: serverAmount.currency,
        reason,
        paystack_refund_reference: paystackRefundRef,
      },
      { outcome: 'success', actorRole: caller.role }
    ),
  ]);

  revalidatePath('/admin/payments');
  revalidatePath('/admin/payments/audit');
  revalidatePath('/admin/enrolments');
  revalidatePath('/admin/certificates');
  revalidatePath('/admin/students');
  revalidatePath(`/admin/students/${payment.student_id}`);
  revalidatePath('/admin/dashboard');

  return {
    success: revokeErrors.length
      ? `Refund processed for ${payment.payment_reference}, but enrolment/certificate revocation could not be verified and needs manual follow-up.`
      : accessCoveredByOtherPayment
        ? `Refund processed for ${payment.payment_reference}. Enrolment and certificates were kept: another successful payment covers this course.`
        : `Refund processed for ${payment.payment_reference}. Course enrolment and certificates have been revoked.`,
  };
}

// =============================================================================
// OP 6: CERTIFICATES ADMIN
// =============================================================================

// Super Admin override waives lesson/assessment completion only. It must
// never waive the account/enrolment gates in checkEligibility: minting or
// reinstating a certificate for a suspended account, a refunded/revoked
// enrolment (is_active=false), or someone never enrolled would defeat the
// refund revocation path. Fail closed on query error.
async function checkCertificateHardGates(
  adminSupabase: Awaited<ReturnType<typeof createAdminClient>>,
  studentId: string,
  courseId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const [{ data: profile, error: profileError }, { data: enrolment, error: enrolmentError }] =
    await Promise.all([
      adminSupabase.from('profiles').select('is_active').eq('id', studentId).maybeSingle(),
      adminSupabase
        .from('enrolments')
        .select('id, is_active')
        .eq('student_id', studentId)
        .eq('course_id', courseId)
        .maybeSingle(),
    ]);
  if (profileError || enrolmentError) {
    return { ok: false, error: 'Could not verify certificate eligibility.' };
  }
  if (!profile || profile.is_active === false) {
    return { ok: false, error: 'This account is not active; override cannot issue a certificate.' };
  }
  if (!enrolment || enrolment.is_active === false) {
    return {
      ok: false,
      error:
        'An active enrolment is required; override cannot issue a certificate for a refunded, revoked, or missing enrolment.',
    };
  }
  return { ok: true };
}

/**
 * (Re)send the certificate-issued email and report the outcome in
 * plain words for the admin success message. Issuing a certificate
 * the student already holds used to return success with NO email
 * sent at all, and fresh-issue email failures were swallowed, so
 * "issued" did not mean an email was on its way (17 Dec 2026).
 * A fresh event key per resend stops the email dedupe from
 * suppressing an admin-initiated resend.
 */
async function sendCertificateEmailForAdmin(
  adminSupabase: Awaited<ReturnType<typeof createAdminClient>>,
  params: {
    certificateId: string;
    certificateNumber: string;
    studentId: string;
    courseId: string;
    resend: boolean;
  }
): Promise<string> {
  const [{ data: studentProfile }, { data: course }] = await Promise.all([
    adminSupabase
      .from('profiles')
      .select('email, full_name')
      .eq('id', params.studentId)
      .maybeSingle(),
    adminSupabase.from('courses').select('title').eq('id', params.courseId).maybeSingle(),
  ]);
  if (!studentProfile?.email) {
    return 'No email was sent: the student profile has no email address.';
  }
  const result = await sendCertificateIssuedEmail(
    studentProfile.email,
    studentProfile.full_name || studentProfile.email.split('@')[0] || 'Student',
    course?.title || 'your course',
    params.certificateNumber,
    {
      userId: params.studentId,
      eventKey: params.resend
        ? `certificate:${params.certificateId}:resent:${new Date().toISOString()}`
        : `certificate:${params.certificateId}`,
    }
  );
  return result.success
    ? `Certificate email ${params.resend ? 're-sent' : 'sent'} to ${studentProfile.email}.`
    : `Certificate email could NOT be sent to ${studentProfile.email}: ${result.error}`;
}

export async function adminRevokeCertificateAction(
  certificateId: string,
  reasonInput: string
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'certificate.revoked',
      'certificate',
      certificateId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(certificateId)) {
    return { error: 'Invalid certificate identifier.' };
  }

  const reason = (reasonInput || '').trim();
  if (reason.length < 3 || reason.length > 300) {
    return { error: 'Please provide a revocation reason (3–300 characters).' };
  }

  const adminSupabase = await createAdminClient();
  const { data: cert } = await adminSupabase
    .from('certificates')
    .select('id, student_id, course_id, certificate_number, is_valid')
    .eq('id', certificateId)
    .maybeSingle();

  if (!cert) {
    await writeAuditLog(
      caller.userId,
      'certificate.revoked',
      'certificate',
      certificateId,
      { reason: 'certificate_not_found' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'Certificate not found.' };
  }
  if (cert.is_valid === false) {
    await writeAuditLog(
      caller.userId,
      'certificate.revoked',
      'certificate',
      certificateId,
      { certificate_number: cert.certificate_number, reason: 'already_revoked' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: 'This certificate is already revoked.' };
  }

  const res = await revokeCertificate(certificateId, reason);
  if (res.error) {
    await writeAuditLog(
      caller.userId,
      'certificate.revoked',
      'certificate',
      certificateId,
      { reason: res.error },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: res.error };
  }

  await writeAuditLog(
    caller.userId,
    'certificate.revoked',
    'certificate',
    certificateId,
    {
      certificate_number: cert.certificate_number,
      student_id: cert.student_id,
      course_id: cert.course_id,
      reason,
      changes: { is_valid: { before: cert.is_valid, after: false } },
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/certificates');
  revalidatePath(`/admin/students/${cert.student_id}`);
  revalidatePath('/student/certificates');
  revalidatePath(`/certificates/verify/${cert.certificate_number}`);
  return { success: `Certificate ${cert.certificate_number} revoked.` };
}

export async function adminReissueCertificateAction(
  certificateId: string,
  overrideEligibility = false
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'certificate.reissued',
      'certificate',
      certificateId,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  if (!isValidUuid(certificateId)) {
    return { error: 'Invalid certificate identifier.' };
  }

  const adminSupabase = await createAdminClient();
  const { data: settings } = await adminSupabase
    .from('platform_settings')
    .select('certificates_enabled')
    .maybeSingle();
  if (!settings?.certificates_enabled) {
    await writeAuditLog(
      caller.userId,
      'certificate.reissued',
      'certificate',
      certificateId,
      { reason: 'certificates_disabled' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: 'Certificates are currently disabled in Platform Settings.' };
  }

  const { data: cert } = await adminSupabase
    .from('certificates')
    .select(
      'id, student_id, course_id, certificate_number, is_valid, revoked_at, revocation_reason, metadata'
    )
    .eq('id', certificateId)
    .maybeSingle();

  if (!cert) {
    await writeAuditLog(
      caller.userId,
      'certificate.reissued',
      'certificate',
      certificateId,
      { reason: 'certificate_not_found' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: 'Certificate not found.' };
  }
  if (cert.is_valid !== false && !cert.revoked_at) {
    return { error: 'This certificate is already valid and cannot be reissued.' };
  }
  const reissueRate = await checkRateLimit(`admin:cert_reissue:${caller.userId}`, 20, 600);
  if (!reissueRate.allowed) {
    return { error: reissueRate.message || 'Too many certificate actions. Please wait.' };
  }

  const eligibility = await checkEligibility(cert.student_id, cert.course_id);
  if (!eligibility.eligible && overrideEligibility && caller.role === 'super_admin') {
    const hardGates = await checkCertificateHardGates(
      adminSupabase,
      cert.student_id,
      cert.course_id
    );
    if (!hardGates.ok) {
      await writeAuditLog(
        caller.userId,
        'certificate.reissued',
        'certificate',
        certificateId,
        {
          certificate_number: cert.certificate_number,
          override_requested: true,
          reason: 'hard_gate_failed',
        },
        { outcome: 'denied', actorRole: caller.role }
      );
      return { error: hardGates.error };
    }
  }
  if (!eligibility.eligible) {
    if (!overrideEligibility || caller.role !== 'super_admin') {
      await writeAuditLog(
        caller.userId,
        'certificate.reissued',
        'certificate',
        certificateId,
        {
          certificate_number: cert.certificate_number,
          override_requested: overrideEligibility,
          reason: overrideEligibility ? 'super_admin_required' : 'not_eligible',
        },
        { outcome: 'denied', actorRole: caller.role }
      );
      return {
        error:
          eligibility.reason ||
          'Student has not met lesson/assessment eligibility requirements. Only a Super Admin can override eligibility.',
      };
    }
  }

  const nowIso = new Date().toISOString();
  const existingMeta =
    cert.metadata && typeof cert.metadata === 'object'
      ? (cert.metadata as Record<string, unknown>)
      : {};

  let reissueQuery = adminSupabase
    .from('certificates')
    .update({
      is_valid: true,
      revoked_at: null,
      revocation_reason: null,
      issued_at: nowIso,
      metadata: {
        ...existingMeta,
        last_reissued_at: nowIso,
        last_reissued_by: caller.userId,
        eligibility_override: !eligibility.eligible,
      },
    })
    .eq('id', certificateId)
    .eq('is_valid', cert.is_valid);
  // Also CAS on revoked_at: the is_valid=true + revoked_at set state would
  // otherwise let two concurrent reissues both match and both notify/email.
  reissueQuery = cert.revoked_at
    ? reissueQuery.eq('revoked_at', cert.revoked_at)
    : reissueQuery.is('revoked_at', null);
  const { data: reissuedRows, error: updateErr } = await reissueQuery.select('id');

  if (!updateErr && (!reissuedRows || reissuedRows.length !== 1)) {
    return { error: 'Certificate changed concurrently. Refresh and try again.' };
  }
  if (updateErr) {
    await writeAuditLog(
      caller.userId,
      'certificate.reissued',
      'certificate',
      certificateId,
      { reason: updateErr.message || 'db_error' },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: updateErr.message || 'Could not reissue certificate.' };
  }

  const [{ data: studentProfile }, { data: course }] = await Promise.all([
    adminSupabase
      .from('profiles')
      .select('email, full_name')
      .eq('id', cert.student_id)
      .maybeSingle(),
    adminSupabase
      .from('courses')
      .select('title')
      .eq('id', cert.course_id)
      .maybeSingle(),
  ]);

  await notifyUsers(
    [cert.student_id],
    {
      title: 'Certificate Reissued',
      body: `Your verified certificate (#${cert.certificate_number}) has been reinstated and is active.`,
      link: '/student/certificates',
    },
    { eventKey: `certificate:${cert.id}:reissued:${nowIso}` }
  );

  let reissueEmailNote = 'No email was sent: the student profile has no email address.';
  if (studentProfile?.email) {
    const emailResult = await sendCertificateIssuedEmail(
      studentProfile.email,
      studentProfile.full_name || studentProfile.email.split('@')[0] || 'Student',
      course?.title || 'your course',
      cert.certificate_number,
      {
        userId: cert.student_id,
        eventKey: `certificate:${cert.id}:reissued:${nowIso}`,
      }
    );
    reissueEmailNote = emailResult.success
      ? `Certificate email sent to ${studentProfile.email}.`
      : `Certificate email could NOT be sent to ${studentProfile.email}: ${emailResult.error}`;
  }

  await writeAuditLog(
    caller.userId,
    'certificate.reissued',
    'certificate',
    certificateId,
    {
      certificate_number: cert.certificate_number,
      student_id: cert.student_id,
      course_id: cert.course_id,
      eligibility_override: !eligibility.eligible,
      changes: {
        is_valid: { before: cert.is_valid, after: true },
        revocation_reason: { before: cert.revocation_reason, after: null },
      },
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/certificates');
  revalidatePath(`/admin/students/${cert.student_id}`);
  revalidatePath('/student/certificates');
  revalidatePath(`/certificates/verify/${cert.certificate_number}`);
  return { success: `Certificate ${cert.certificate_number} reissued. ${reissueEmailNote}` };
}

export async function adminIssueCertificateAction(
  _prevState: FormActionState,
  formData: FormData
): Promise<FormActionState> {
  let caller;
  try {
    caller = await requireRole(['admin', 'super_admin']);
    await requireStepUp(caller.userId);
  } catch (err) {
    await writeAuditLog(
      null,
      'certificate.issued_admin',
      'certificate',
      undefined,
      { reason: 'permission_denied' },
      { outcome: 'denied' }
    );
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  const studentId = String(formData.get('studentId') ?? '').trim();
  const courseId = String(formData.get('courseId') ?? '').trim();
  const overrideEligibility = formData.get('overrideEligibility') === 'on';

  if (!isValidUuid(studentId) || !isValidUuid(courseId)) {
    return { error: 'Please select a valid student and course.' };
  }

  const adminSupabase = await createAdminClient();
  const { data: settings } = await adminSupabase
    .from('platform_settings')
    .select('certificates_enabled')
    .maybeSingle();
  if (!settings?.certificates_enabled) {
    await writeAuditLog(
      caller.userId,
      'certificate.issued_admin',
      'certificate',
      undefined,
      { student_id: studentId, course_id: courseId, reason: 'certificates_disabled' },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: 'Certificates are currently disabled in Platform Settings.' };
  }

  const { data: existing } = await adminSupabase
    .from('certificates')
    .select('id, is_valid, revoked_at, certificate_number')
    .eq('student_id', studentId)
    .eq('course_id', courseId)
    .maybeSingle();

  if (existing) {
    if (existing.is_valid === false || existing.revoked_at) {
      return adminReissueCertificateAction(existing.id, overrideEligibility);
    }
    // Already issued: re-send the certificate email instead of
    // silently sending nothing, and say so in the result.
    const emailNote = await sendCertificateEmailForAdmin(adminSupabase, {
      certificateId: existing.id,
      certificateNumber: existing.certificate_number,
      studentId,
      courseId,
      resend: true,
    });
    return {
      success: `Student already holds active certificate #${existing.certificate_number}. ${emailNote}`,
    };
  }

  const eligibility = await checkEligibility(studentId, courseId);
  if (eligibility.eligible) {
    const result = await issueCertificate(studentId, courseId);
    if (result.error || !result.certificate) {
      await writeAuditLog(
        caller.userId,
        'certificate.issued_admin',
        'certificate',
        undefined,
        {
          student_id: studentId,
          course_id: courseId,
          reason: result.error || 'issue_failed',
        },
        { outcome: 'failure', actorRole: caller.role }
      );
      return { error: result.error || 'Could not issue certificate.' };
    }
    await writeAuditLog(
      caller.userId,
      'certificate.issued_admin',
      'certificate',
      result.certificate.id,
      {
        certificate_number: result.certificate.certificate_number,
        student_id: studentId,
        course_id: courseId,
        eligibility_override: false,
      },
      { outcome: 'success', actorRole: caller.role }
    );
    revalidatePath('/admin/certificates');
    revalidatePath(`/admin/students/${studentId}`);
    return {
      success:
        `Issued certificate #${result.certificate.certificate_number}. ` +
        (result.emailSent
          ? 'Certificate email sent to the student.'
          : `Certificate email could NOT be sent: ${result.emailError || 'unknown error'}`),
    };
  }

  if (!overrideEligibility || caller.role !== 'super_admin') {
    await writeAuditLog(
      caller.userId,
      'certificate.issued_admin',
      'certificate',
      undefined,
      {
        student_id: studentId,
        course_id: courseId,
        override_requested: overrideEligibility,
        reason: overrideEligibility ? 'super_admin_required' : 'not_eligible',
      },
      { outcome: 'denied', actorRole: caller.role }
    );
    return {
      error:
        eligibility.reason ||
        'Student has not met completion/assessment requirements. Only a Super Admin can override eligibility.',
    };
  }

  const hardGates = await checkCertificateHardGates(adminSupabase, studentId, courseId);
  if (!hardGates.ok) {
    await writeAuditLog(
      caller.userId,
      'certificate.issued_admin',
      'certificate',
      undefined,
      {
        student_id: studentId,
        course_id: courseId,
        override_requested: true,
        reason: 'hard_gate_failed',
      },
      { outcome: 'denied', actorRole: caller.role }
    );
    return { error: hardGates.error };
  }

  let inserted: any = null;
  let insertErr: { code?: string; message?: string; details?: string; constraint?: string } | null =
    null;

  for (let attempt = 0; attempt < MAX_CERT_NUMBER_RETRIES; attempt += 1) {
    const certificateNumber = generateCertificateNumber();
    const nowIso = new Date().toISOString();
    const { data, error } = await adminSupabase
      .from('certificates')
      .insert({
        student_id: studentId,
        course_id: courseId,
        certificate_number: certificateNumber,
        is_valid: true,
        issued_at: nowIso,
        metadata: {
          issued_by_admin: caller.userId,
          eligibility_override: true,
        },
      })
      .select('*')
      .single();

    if (!error && data) {
      inserted = data;
      insertErr = null;
      break;
    }

    insertErr = error;
    const conflictKind = error ? classifyCertificateUniqueError(error) : null;
    if (conflictKind === 'certificate_number') {
      continue;
    }
    if (conflictKind === 'student_course') {
      const { data: raceRow } = await adminSupabase
        .from('certificates')
        .select('id, is_valid, revoked_at, certificate_number')
        .eq('student_id', studentId)
        .eq('course_id', courseId)
        .maybeSingle();
      if (raceRow) {
        if (raceRow.is_valid === false || raceRow.revoked_at) {
          return adminReissueCertificateAction(raceRow.id, overrideEligibility);
        }
        const emailNote = await sendCertificateEmailForAdmin(adminSupabase, {
          certificateId: raceRow.id,
          certificateNumber: raceRow.certificate_number,
          studentId,
          courseId,
          resend: true,
        });
        return {
          success: `Student already holds active certificate #${raceRow.certificate_number}. ${emailNote}`,
        };
      }
    }
    break;
  }

  if (insertErr || !inserted) {
    await writeAuditLog(
      caller.userId,
      'certificate.issued_admin',
      'certificate',
      undefined,
      {
        student_id: studentId,
        course_id: courseId,
        eligibility_override: true,
        reason: insertErr?.message || 'db_error',
      },
      { outcome: 'failure', actorRole: caller.role }
    );
    return { error: insertErr?.message || 'Could not issue certificate.' };
  }

  const [{ data: studentProfile }, { data: course }] = await Promise.all([
    adminSupabase
      .from('profiles')
      .select('email, full_name')
      .eq('id', studentId)
      .maybeSingle(),
    adminSupabase.from('courses').select('title').eq('id', courseId).maybeSingle(),
  ]);

  await notifyUsers(
    [studentId],
    {
      title: 'Certificate Issued!',
      body: `Your verified certificate (#${inserted.certificate_number}) is now ready.`,
      link: '/student/certificates',
    },
    { eventKey: `certificate:${inserted.id}` }
  );

  let overrideEmailNote = 'No email was sent: the student profile has no email address.';
  if (studentProfile?.email) {
    const emailResult = await sendCertificateIssuedEmail(
      studentProfile.email,
      studentProfile.full_name || studentProfile.email.split('@')[0] || 'Student',
      course?.title || 'your course',
      inserted.certificate_number,
      { userId: studentId, eventKey: `certificate:${inserted.id}` }
    );
    overrideEmailNote = emailResult.success
      ? `Certificate email sent to ${studentProfile.email}.`
      : `Certificate email could NOT be sent to ${studentProfile.email}: ${emailResult.error}`;
  }

  await writeAuditLog(
    caller.userId,
    'certificate.issued_admin',
    'certificate',
    inserted.id,
    {
      certificate_number: inserted.certificate_number,
      student_id: studentId,
      course_id: courseId,
      eligibility_override: true,
    },
    { outcome: 'success', actorRole: caller.role }
  );

  revalidatePath('/admin/certificates');
  revalidatePath(`/admin/students/${studentId}`);
  revalidatePath('/student/certificates');
  return {
    success: `Issued certificate #${inserted.certificate_number} (Super Admin override). ${overrideEmailNote}`,
  };
}

export async function searchAdminStudentsAction(queryInput: string): Promise<{
  students?: { id: string; full_name: string | null; email: string }[];
  error?: string;
}> {
  try {
    await requireRole(['admin', 'super_admin']);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Permission denied.' };
  }

  const safeQ = sanitizePostgrestSearch(queryInput || '');
  if ((queryInput || '').trim() && !safeQ) {
    return { students: [] };
  }
  const adminSupabase = await createAdminClient();
  let query = adminSupabase
    .from('profiles')
    .select('id, full_name, email')
    .eq('role', 'student')
    .eq('is_active', true)
    .order('full_name', { ascending: true })
    .limit(50);

  if (safeQ) {
    query = query.or(`full_name.ilike.%${safeQ}%,email.ilike.%${safeQ}%`);
  }

  const { data, error } = await query;
  if (error) {
    return { error: error.message || 'Could not search students.' };
  }
  return { students: data || [] };
}
