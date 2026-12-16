import type { UserRole } from '@/types';

export const VALID_USER_ROLES: readonly UserRole[] = [
  'student',
  'instructor',
  'admin',
  'super_admin',
] as const;

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PHONE_FORMAT_REGEX = /^\+?[0-9\s().-]{7,30}$/;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function isValidPhone(value: string): boolean {
  const trimmed = value.trim();
  if (!PHONE_FORMAT_REGEX.test(trimmed)) return false;
  const digitCount = (trimmed.match(/\d/g) || []).length;
  return digitCount >= 7 && digitCount <= 15;
}

/** Escape SQL LIKE wildcards (\, %, _). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Sanitize free-text search input before interpolating into a PostgREST `.or(...)`
 * filter expression: strips control chars, replaces PostgREST delimiter/quoting
 * tokens (`,`, `(`, `)`, `*`, `"`) that could break or alter filter trees,
 * caps length, and escapes SQL LIKE wildcards.
 */
export function sanitizePostgrestSearch(value: string): string {
  const stripped = value
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/[,()*"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return escapeLike(stripped);
}

export function isLastSuperAdminDbError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  const msg = (error.message || '').toLowerCase();
  return msg.includes('last active super_admin') || msg.includes('last active super admin');
}

export function isPrivilegedAdminRole(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'super_admin';
}

export function canManageTargetUserRole(input: {
  callerRole: string;
  targetCurrentRole: string;
  nextRole: UserRole;
  isSelf: boolean;
  activeSuperAdminCount: number;
  targetIsActive: boolean;
}): { ok: true } | { ok: false; error: string } {
  if (!isPrivilegedAdminRole(input.callerRole)) {
    return { ok: false, error: 'You do not have permission to change user roles.' };
  }

  if (!VALID_USER_ROLES.includes(input.nextRole)) {
    return { ok: false, error: 'Invalid role selected.' };
  }

  // Only super_admin may grant, modify, or revoke admin / super_admin privileges.
  const touchesAdminRole =
    isPrivilegedAdminRole(input.targetCurrentRole) ||
    isPrivilegedAdminRole(input.nextRole);

  if (touchesAdminRole && input.callerRole !== 'super_admin') {
    return {
      ok: false,
      error: 'Only a Super Admin can assign or modify Admin or Super Admin roles.',
    };
  }

  if (input.isSelf && input.nextRole !== input.targetCurrentRole) {
    return {
      ok: false,
      error: 'You cannot change your own role from this panel.',
    };
  }

  if (
    input.targetCurrentRole === 'super_admin' &&
    input.targetIsActive &&
    input.nextRole !== 'super_admin' &&
    input.activeSuperAdminCount <= 1
  ) {
    return {
      ok: false,
      error: 'Cannot demote the last active Super Admin.',
    };
  }

  return { ok: true };
}

export function canToggleTargetUserActive(input: {
  callerRole: string;
  targetRole: string;
  isSelf: boolean;
  nextActive: boolean;
  activeSuperAdminCount: number;
  targetCurrentlyActive: boolean;
}): { ok: true } | { ok: false; error: string } {
  if (!isPrivilegedAdminRole(input.callerRole)) {
    return { ok: false, error: 'You do not have permission to change account status.' };
  }

  if (input.isSelf && !input.nextActive) {
    return { ok: false, error: 'You cannot deactivate your own account.' };
  }

  if (isPrivilegedAdminRole(input.targetRole) && input.callerRole !== 'super_admin') {
    return {
      ok: false,
      error: 'Only a Super Admin can deactivate or reactivate administrator accounts.',
    };
  }

  if (
    !input.nextActive &&
    input.targetRole === 'super_admin' &&
    input.targetCurrentlyActive &&
    input.activeSuperAdminCount <= 1
  ) {
    return {
      ok: false,
      error: 'Cannot deactivate the last active Super Admin.',
    };
  }

  return { ok: true };
}

/**
 * Derive the refundable Paystack minor-unit amount strictly from persisted
 * database payment records. Never accepts any client-supplied figure.
 */
export function resolveServerRefundMinor(payment: {
  status: string;
  amount: number | string;
  currency?: string | null;
  metadata?: Record<string, unknown> | null;
}): { ok: true; amountMinor: number; currency: string; isZeroAmount: boolean } | { ok: false; error: string } {
  if (payment.status === 'refunded') {
    return { ok: false, error: 'This payment has already been refunded.' };
  }
  if (payment.status !== 'successful') {
    return {
      ok: false,
      error: 'Only verified successful payments can be refunded.',
    };
  }

  const currency = (payment.currency || '').trim().toUpperCase();
  if (currency !== 'NGN' && currency !== 'USD') {
    return { ok: false, error: 'Recorded payment currency is invalid. Reconcile before refunding.' };
  }
  const meta =
    payment.metadata && typeof payment.metadata === 'object' && !Array.isArray(payment.metadata)
      ? payment.metadata
      : null;
  if (meta?.refund) {
    return { ok: false, error: 'This payment already has a recorded refund.' };
  }
  const metaChargedMinor = meta?.charged_amount_minor;
  const metaExpectedMinor = meta?.expected_amount_minor;

  const rowAmountMajor = Number(payment.amount);
  if (
    !Number.isFinite(rowAmountMajor) ||
    rowAmountMajor < 0 ||
    Math.abs(rowAmountMajor * 100 - Math.round(rowAmountMajor * 100)) > 1e-6
  ) {
    return { ok: false, error: 'Recorded payment amount is invalid.' };
  }
  // A present-but-malformed recorded charge must fail closed, not be
  // silently ignored in favour of the row amount.
  for (const recorded of [meta?.charged_amount_minor, meta?.expected_amount_minor]) {
    if (recorded !== undefined && recorded !== null &&
        (typeof recorded !== 'number' || !Number.isInteger(recorded) || recorded < 0)) {
      return { ok: false, error: 'Recorded charged amount is invalid. Reconcile in Paystack before refunding.' };
    }
  }

  let amountMinor = Math.round(rowAmountMajor * 100);
  const rowMinor = amountMinor;
  if (typeof metaChargedMinor === 'number' && Number.isInteger(metaChargedMinor)) {
    // Charged includes customer-borne fee: must cover row amount, sane cap.
    if (metaChargedMinor < rowMinor || metaChargedMinor > Math.ceil(rowMinor * 1.2) + 10000) {
      return { ok: false, error: 'Recorded charged amount does not match payment amount. Reconcile in Paystack before refunding.' };
    }
    amountMinor = metaChargedMinor;
  } else if (typeof metaExpectedMinor === 'number' && Number.isInteger(metaExpectedMinor)) {
    if (metaExpectedMinor !== rowMinor) {
      return { ok: false, error: 'Recorded expected amount does not match payment amount. Reconcile before refunding.' };
    }
    amountMinor = metaExpectedMinor;
  }
  if (rowMinor > 0 && amountMinor === 0) {
    return { ok: false, error: 'Computed refund amount is invalid.' };
  }

  if (!Number.isInteger(amountMinor) || amountMinor < 0) {
    return { ok: false, error: 'Computed refund amount is invalid.' };
  }

  return {
    ok: true,
    amountMinor,
    currency,
    isZeroAmount: amountMinor === 0,
  };
}

/** Single source of truth: a certificate is valid only if is_valid AND not revoked. */
export function certificateIsValid(cert: {
  is_valid?: boolean | null;
  revoked_at?: string | null;
}): boolean {
  return cert.is_valid === true && !cert.revoked_at;
}

/**
 * passed is nullable in the schema; a submitted attempt with passed=null
 * (legacy/partial write) must not be reported as Failed.
 */
export function attemptOutcome(attempt: {
  submitted_at?: string | null;
  passed?: boolean | null;
}): 'In Progress' | 'Passed' | 'Failed' | 'Submitted' {
  if (!attempt.submitted_at) return 'In Progress';
  if (attempt.passed === true) return 'Passed';
  if (attempt.passed === false) return 'Failed';
  return 'Submitted';
}
