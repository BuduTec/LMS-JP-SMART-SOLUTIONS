/**
 * Enrolment currency helpers (security fix, 11 Dec 2026).
 *
 * An enrolment grants access only while it is active AND unexpired.
 * `is_enrolled()` enforces the same rule inside RLS; direct enrolment
 * lookups in app code must enforce it too, because the enrolments RLS
 * policy returns the row and the code decides.
 */

/**
 * PostgREST OR-filter for "not expired": expires_at is null or in the
 * future. Use alongside `.eq('is_active', true)` on every enrolment
 * lookup that gates access or builds an audience.
 */
export function notExpiredFilter(): string {
  return `expires_at.is.null,expires_at.gt.${new Date().toISOString()}`;
}

/** True when an enrolment row already fetched is currently usable. */
export function isEnrolmentCurrent(enrolment: {
  is_active: boolean;
  expires_at: string | null;
} | null | undefined): boolean {
  if (!enrolment || !enrolment.is_active) return false;
  if (enrolment.expires_at && new Date(enrolment.expires_at).getTime() <= Date.now()) {
    return false;
  }
  return true;
}
