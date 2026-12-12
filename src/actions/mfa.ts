'use server';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { writeAuditLog } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import { APP_SESSION_COOKIE, hasFreshStepUp, setStepUpCookie, verifyPayload, type AppSessionPayload } from '@/lib/security';
import { securityAlert } from '@/lib/security-alerts';

async function currentUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { supabase, user: null, profile: null };
  const { data: profile } = await supabase.from('profiles').select('role,is_active').eq('id', user.id).single();
  return { supabase, user, profile };
}
function safeNext(v: unknown): string {
  return typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !/[\\\s]/.test(v) ? v : '/student/dashboard';
}
export async function startMfaEnrolment(prev: any, formData: FormData) {
  const { supabase, user, profile } = await currentUser();
  if (!user || profile?.is_active === false) return { error: 'Please sign in again.' };
  const limit = await checkRateLimit(`mfa:enrol:${user.id}`, 5, 600);
  if (!limit.allowed) return { error: limit.message || 'Too many attempts.' };
  // Clean up abandoned unverified factors so repeated enrolment attempts
  // cannot exhaust the per-user factor cap and lock staff out of MFA.
  const { data: existing } = await supabase.auth.mfa.listFactors();
  if (existing?.totp?.some((f) => f.status === 'verified')) return { error: 'An authenticator is already enrolled. Verify with it instead.' };
  for (const f of existing?.totp || []) { if (f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id }); }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `JP Academy ${new Date().toISOString().slice(0, 10)}` });
  if (error || !data) return { error: 'MFA enrolment is unavailable. Ensure TOTP is enabled in Supabase Auth settings.' };
  return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret, next: safeNext(formData.get('next')) };
}
export async function verifyMfa(prev: any, formData: FormData) {
  const { supabase, user, profile } = await currentUser();
  if (!user) return { error: 'Please sign in again.' };
  const code = String(formData.get('code') || '').replace(/\s/g, '');
  const factorId = String(formData.get('factorId') || '');
  if (!/^\d{6}$/.test(code) || !factorId) return { error: 'Enter the 6-digit code.' };
  const limit = await checkRateLimit(`mfa:verify:${user.id}`, 8, 600);
  if (!limit.allowed) return { error: limit.message || 'Too many attempts.' };
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) {
    await writeAuditLog(user.id, 'auth.mfa_failed', 'auth', user.id, {}, { outcome: 'failure', actorRole: profile?.role });
    await securityAlert('mfa-failed', 'MFA verification failed', `A staff/user account failed MFA verification. Role: ${profile?.role || 'unknown'}.`, user.id, profile?.role);
    return { error: 'Invalid or expired code.' };
  }
  const enrolled = formData.get('mode') === 'enrol';
  await writeAuditLog(user.id, enrolled ? 'auth.mfa_enrolled' : 'auth.mfa_verified', 'auth', user.id, {}, { outcome: 'success', actorRole: profile?.role });
  if (enrolled) await securityAlert('mfa-enrolled', 'MFA enrolled', `MFA was enrolled for a ${profile?.role || 'user'} account.`, user.id, profile?.role);
  await setStepUpCookie(user.id);
  redirect(safeNext(formData.get('next')));
}
export async function unenrollMfa(prev: any, formData: FormData) {
  const { supabase, user, profile } = await currentUser();
  if (!user) return { error: 'Please sign in again.' };
  if (!(await hasFreshStepUp(user.id))) return { error: 'Step-up verification required first (/mfa/step-up).' };
  const factorId = String(formData.get('factorId') || '');
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) return { error: 'Could not remove MFA factor.' };
  await writeAuditLog(user.id, 'auth.mfa_unenrolled', 'auth', user.id, {}, { outcome: 'success', actorRole: profile?.role });
  await securityAlert('mfa-unenrolled', 'MFA removed', `MFA was removed from a ${profile?.role || 'user'} account.`, user.id, profile?.role);
  return { success: 'MFA factor removed. Staff accounts must enrol again before privileged access.' };
}
export async function stepUpVerify(prev: any, formData: FormData) {
  const { supabase, user, profile } = await currentUser();
  if (!user) return { error: 'Please sign in again.' };
  const limit = await checkRateLimit(`mfa:stepup:${user.id}`, 8, 600);
  if (!limit.allowed) return { error: limit.message || 'Too many attempts.' };
  const code = String(formData.get('code') || '').replace(/\s/g, '');
  // TOTP only: a password re-sign-in would replace the session and can
  // downgrade AAL2 -> AAL1, breaking the very staff actions step-up gates.
  let ok = false;
  if (/^\d{6}$/.test(code)) {
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const factor = factors?.totp?.find((f) => f.status === 'verified');
    if (!factor) return { error: 'No authenticator enrolled. Set up MFA first at /mfa.' };
    ok = !(await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code })).error;
  }
  if (!ok) {
    await writeAuditLog(user.id, 'auth.mfa_failed', 'auth', user.id, { step_up: true }, { outcome: 'failure', actorRole: profile?.role });
    return { error: 'Verification failed.' };
  }
  await setStepUpCookie(user.id);
  await writeAuditLog(user.id, 'auth.step_up_verified', 'auth', user.id, {}, { outcome: 'success', actorRole: profile?.role });
  redirect(safeNext(formData.get('next')));
}
export async function revokeOtherSessions() {
  const { supabase, user, profile } = await currentUser();
  if (!user) redirect('/login');
  await supabase.auth.signOut({ scope: 'others' });
  try {
    const admin = await createAdminClient();
    const store = await cookies();
    const current = await verifyPayload<AppSessionPayload>(store.get(APP_SESSION_COOKIE)?.value);
    const { sha256Hex } = await import('@/lib/security');
    let q = admin.from('app_sessions' as never).update({ revoked_at: new Date().toISOString() } as never).eq('user_id', user.id).is('revoked_at', null);
    if (current) q = q.neq('id_hash', await sha256Hex(current.sid));
    await q;
  } catch { /* Supabase scope revoke already applied */ }
  await writeAuditLog(user.id, 'auth.session_revoked', 'auth', user.id, { scope: 'others' }, { outcome: 'success', actorRole: profile?.role });
  await securityAlert('sessions-revoked', 'Other sessions revoked', `Other sessions were revoked for a ${profile?.role || 'user'} account.`, user.id, profile?.role);
  redirect('/account/security?revoked=1');
}
export async function revokeSession(formData: FormData) {
  const { user, profile } = await currentUser();
  if (!user) redirect('/login');
  const idHash = String(formData.get('idHash') || '');
  if (/^[a-f0-9]{64}$/.test(idHash)) {
    const admin = await createAdminClient();
    await admin.from('app_sessions' as never).update({ revoked_at: new Date().toISOString() } as never).eq('user_id', user.id).eq('id_hash', idHash);
    await writeAuditLog(user.id, 'auth.session_revoked', 'auth', user.id, { scope: 'device' }, { outcome: 'success', actorRole: profile?.role });
  }
  redirect('/account/security');
}