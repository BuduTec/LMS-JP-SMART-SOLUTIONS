import { createClient } from '@/lib/supabase/server';
import { mfaRequiredForRole } from '@/lib/security';

/** Roles that may perform privileged admin/instructor work. */
export type PrivilegedRole = 'admin' | 'super_admin' | 'instructor';

export type Caller = {
  userId: string;
  email: string | undefined;
  role: string;
  aal: string;
};

/**
 * Returns the signed-in caller's identity and role, or null when there is
 * no signed-in user or no profile row. The role comes ONLY from the
 * profiles table — never from the email address (the old admin-store
 * granted super_admin by email substring, a privilege-escalation vector).
 */
export async function getCaller(): Promise<Caller | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', user.id)
    .single();
  if (!profile?.role) return null;
  // Disabled accounts (security fix, 11 Dec 2026): a profile with
  // is_active = false has no access anywhere, whatever its role. Every
  // server action that resolves its caller through here refuses them.
  if (profile.is_active === false) return null;
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  return { userId: user.id, email: user.email, role: profile.role as string, aal: aal?.currentLevel || 'aal1' };
}

/**
 * Throws unless the caller is signed in with one of the allowed roles.
 * Server actions call this first; the RLS policies are the backstop.
 */
export async function requireRole(allowed: PrivilegedRole[]): Promise<Caller> {
  const caller = await getCaller();
  if (!caller || !(allowed as string[]).includes(caller.role)) {
    throw new Error('You do not have permission to perform this action.');
  }
  if (mfaRequiredForRole(caller.role) && caller.aal !== 'aal2') {
    throw new Error('MFA verification required. Open /mfa and verify, then retry.');
  }
  return caller;
}

/**
 * Throws unless the caller may manage the given course. Admins and
 * super_admins may manage any course; an instructor may manage only
 * courses where courses.instructor_id is their own user id. (RLS alone
 * allows any instructor to write any module/lesson, so the scoping must
 * be enforced here, in the action.)
 */
export async function requireCourseAccess(courseId: string): Promise<Caller> {
  const caller = await requireRole(['admin', 'super_admin', 'instructor']);
  if (caller.role === 'instructor') {
    const supabase = await createClient();
    const { data: course } = await supabase
      .from('courses')
      .select('instructor_id')
      .eq('id', courseId)
      .single();
    if (!course || course.instructor_id !== caller.userId) {
      throw new Error('You can only manage your own courses.');
    }
  }
  return caller;
}

/**
 * Checks Supabase MFA Authenticator Assurance Level for sensitive admin
 * mutations (e.g. pricing updates, admin role changes, payment refunds).
 *
 * - If the account has MFA enrolled (`nextLevel === 'aal2'`) and the current
 *   session has not satisfied MFA (`currentLevel !== 'aal2'`), returns
 *   `{ ok: false }` so callers fail closed.
 * - If MFA is not enrolled on the account yet (`nextLevel !== 'aal2'`),
 *   returns `{ ok: true }` so existing workflows continue operating until
 *   MFA is enabled in Supabase Auth.
 */
export async function checkMfaAal2IfEnrolled(
  actionDescription = 'performing this sensitive action'
): Promise<
  | { ok: true; currentLevel: string | null; nextLevel: string | null }
  | { ok: false; currentLevel: string | null; nextLevel: string | null; error: string }
> {
  const supabase = await createClient();
  const mfa = (supabase.auth as unknown as {
    mfa?: {
      getAuthenticatorAssuranceLevel?: () => Promise<{
        data: { currentLevel: string | null; nextLevel: string | null } | null;
        error: { message?: string } | null;
      }>;
    };
  }).mfa;

  if (typeof mfa?.getAuthenticatorAssuranceLevel !== 'function') {
    // Fail closed: a sensitive action must not proceed when the session
    // assurance level cannot be determined at all.
    return {
      ok: false,
      currentLevel: null,
      nextLevel: null,
      error: 'Could not verify your session security level. Please sign in again.',
    };
  }

  const { data, error } = await mfa.getAuthenticatorAssuranceLevel();
  if (error || !data) {
    return {
      ok: false,
      currentLevel: null,
      nextLevel: null,
      error: 'Could not verify your session security level. Please sign in again.',
    };
  }

  if (data.nextLevel === 'aal2' && data.currentLevel !== 'aal2') {
    return {
      ok: false,
      currentLevel: data.currentLevel,
      nextLevel: data.nextLevel,
      error: `Multi-factor verification (AAL2) is required before ${actionDescription}.`,
    };
  }

  return {
    ok: true,
    currentLevel: data.currentLevel,
    nextLevel: data.nextLevel,
  };
}
