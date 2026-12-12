'use server';

import { headers } from 'next/headers';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { sendWelcomeEmail } from '@/lib/email';
import { checkRateLimit } from '@/lib/rate-limit';
import { normalizeIpAddress, writeAuditLog } from '@/lib/audit';
import { APP_SESSION_COOKIE, clearSecurityCookies, mfaRequiredForRole, sha256Hex, turnstileGate, verifyPayload, type AppSessionPayload } from '@/lib/security';
import { revokeAppSession, startAppSession } from '@/lib/app-sessions';
import { securityAlert } from '@/lib/security-alerts';
import { cookies } from 'next/headers';

function sanitizeRedirectPath(value: unknown, fallback = '/student/dashboard'): string {
  if (typeof value !== 'string' || value.length === 0) return fallback;
  if (value !== value.trim()) return fallback;
  if (/[\u0000-\u001f\u007f\\\s]/.test(value)) return fallback;
  if (!value.startsWith('/')) return fallback;
  if (value.startsWith('//')) return fallback;
  if (/^\/%(2f|5c)/i.test(value)) return fallback;
  return value;
}

async function getRequestIp(): Promise<string | null> {
  try {
    const hdrs = await headers();
    const raw = hdrs.get('x-forwarded-for') || hdrs.get('x-real-ip');
    return normalizeIpAddress(raw);
  } catch {
    return null;
  }
}

const SignInSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

const SignUpSchema = z.object({
  fullName: z.string().min(2, 'Full name is required'),
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(12, 'Password must be at least 12 characters'),
});

export async function signIn(prevState: any, formData: FormData) {
  const rawEmail = formData.get('email');
  const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
  const emailNormalized = email.toLowerCase();
  const password = (formData.get('password') as string) || '';
  const safeRedirect = sanitizeRedirectPath(
    formData.get('redirect'),
    '/student/dashboard'
  );
  const captchaToken = String(formData.get('captchaToken') || '');
  const remember = formData.get('remember') === 'on';
  const captchaError = turnstileGate(captchaToken);
  if (captchaError) return { error: captchaError };

  const validated = SignInSchema.safeParse({ email, password });
  if (!validated.success) {
    await writeAuditLog(
      null,
      'auth.login',
      'auth',
      undefined,
      { method: 'password', reason: 'validation_error' },
      { outcome: 'failure' }
    );
    return { error: validated.error.errors[0].message };
  }

  const clientIp = await getRequestIp();
  const ipKey = clientIp || 'unknown';
  const [ipLimit, acctLimit] = await Promise.all([
    checkRateLimit(`auth:signin_ip:${ipKey}`, 25, 600),
    checkRateLimit(`auth:signin_acct:${ipKey}:${(await sha256Hex(emailNormalized)).slice(0, 32)}`, 10, 600),
  ]);
  if (!ipLimit.allowed || !acctLimit.allowed) {
    await writeAuditLog(
      null,
      'auth.login',
      'auth',
      undefined,
      {
        method: 'password',
        reason: 'rate_limited',
      },
      { outcome: 'denied', ip: clientIp }
    );
    await securityAlert('auth-rate-limited', 'Auth rate limit triggered', 'Repeated sign-in attempts were rate limited.', null, null);
    return {
      error:
        ipLimit.message ||
        acctLimit.message ||
        'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: captchaToken ? { captchaToken } : undefined,
  });

  if (error || !data.user) {
    await writeAuditLog(
      null,
      'auth.login',
      'auth',
      undefined,
      {
        method: 'password',
        reason: error?.code || 'invalid_credentials',
      },
      { outcome: 'failure', ip: clientIp }
    );
    // Generic message: prevents account existence and email-confirmation enumeration.
    return { error: 'Invalid email or password.' };
  }

  // Determine user role for redirection
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', data.user.id)
    .single();

  // Disabled or profile-less accounts: refuse sign-in.
  if (!profile || profile.is_active === false) {
    await supabase.auth.signOut();
    await writeAuditLog(
      data.user.id,
      'auth.login',
      'auth',
      data.user.id,
      { method: 'password', reason: 'account_disabled' },
      { outcome: 'denied', actorRole: profile?.role, ip: clientIp }
    );
    return {
      error:
        'Unable to sign in with these credentials. Please contact support if you need assistance.',
    };
  }

  let target = safeRedirect;
  if (safeRedirect === '/student/dashboard') {
    if (profile?.role === 'admin' || profile?.role === 'super_admin') {
      target = '/admin/dashboard';
    } else if (profile?.role === 'instructor') {
      target = '/instructor/dashboard';
    } else {
      target = '/student/dashboard';
    }
  }

  await startAppSession(data.user.id, profile?.role ?? 'student', remember);
  if (mfaRequiredForRole(profile?.role)) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== 'aal2') target = `/mfa?next=${encodeURIComponent(target)}`;
  }
  await writeAuditLog(
    data.user.id,
    'auth.login',
    'auth',
    data.user.id,
    { method: 'password', target },
    { outcome: 'success', actorRole: profile?.role ?? 'student', ip: clientIp }
  );

  redirect(target);
}

export async function staffSignIn(prevState: any, formData: FormData) {
  const rawEmail = formData.get('email');
  const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
  const emailNormalized = email.toLowerCase();
  const password = (formData.get('password') as string) || '';
  const captchaToken = String(formData.get('captchaToken') || '');
  const captchaError = turnstileGate(captchaToken);
  if (captchaError) return { error: captchaError };
  const requestedRedirect = sanitizeRedirectPath(
    formData.get('redirect'),
    ''
  );

  const validated = SignInSchema.safeParse({ email, password });
  if (!validated.success) {
    await writeAuditLog(
      null,
      'auth.login',
      'auth',
      undefined,
      { method: 'staff_password', reason: 'validation_error' },
      { outcome: 'failure' }
    );
    return { error: validated.error.errors[0].message };
  }

  const clientIp = await getRequestIp();
  const ipKey = clientIp || 'unknown';
  const [ipLimit, acctLimit] = await Promise.all([
    checkRateLimit(`auth:staff_signin_ip:${ipKey}`, 20, 600),
    checkRateLimit(`auth:staff_signin_acct:${ipKey}:${(await sha256Hex(emailNormalized)).slice(0, 32)}`, 8, 600),
  ]);
  if (!ipLimit.allowed || !acctLimit.allowed) {
    await writeAuditLog(
      null,
      'auth.login',
      'auth',
      undefined,
      {
        method: 'staff_password',
        reason: 'rate_limited',
      },
      { outcome: 'denied', ip: clientIp }
    );
    await securityAlert('auth-rate-limited', 'Auth rate limit triggered', 'Repeated sign-in attempts were rate limited.', null, null);
    return {
      error:
        ipLimit.message ||
        acctLimit.message ||
        'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: captchaToken ? { captchaToken } : undefined,
  });

  if (error || !data.user) {
    await writeAuditLog(
      null,
      'auth.login',
      'auth',
      undefined,
      {
        method: 'staff_password',
        reason: error?.code || 'invalid_credentials',
      },
      { outcome: 'failure', ip: clientIp }
    );
    return { error: 'Invalid email or password.' };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', data.user.id)
    .single();

  if (profile?.is_active === false) {
    await supabase.auth.signOut();
    await writeAuditLog(
      data.user.id,
      'auth.login',
      'auth',
      data.user.id,
      { method: 'staff_password', reason: 'account_disabled' },
      { outcome: 'denied', actorRole: profile.role, ip: clientIp }
    );
    return {
      error:
        'Unable to sign in with these credentials. Please contact support if you need assistance.',
    };
  }

  const isStaffRole =
    profile?.role === 'admin' ||
    profile?.role === 'super_admin' ||
    profile?.role === 'instructor';

  if (!isStaffRole) {
    await supabase.auth.signOut();
    await writeAuditLog(
      data.user.id,
      'auth.login',
      'auth',
      data.user.id,
      { method: 'staff_password', reason: 'non_staff_role_on_staff_entry' },
      { outcome: 'denied', actorRole: profile?.role ?? 'student', ip: clientIp }
    );
    return { error: 'Invalid email or password.' };
  }

  let target =
    profile.role === 'admin' || profile.role === 'super_admin'
      ? '/admin/dashboard'
      : '/instructor/dashboard';

  if (requestedRedirect) {
    if (
      (profile.role === 'admin' || profile.role === 'super_admin') &&
      (requestedRedirect.startsWith('/admin') ||
        requestedRedirect.startsWith('/instructor'))
    ) {
      target = requestedRedirect;
    } else if (
      profile.role === 'instructor' &&
      requestedRedirect.startsWith('/instructor')
    ) {
      target = requestedRedirect;
    }
  }

  await startAppSession(data.user.id, profile.role, false);
  if (mfaRequiredForRole(profile.role)) {
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.currentLevel !== 'aal2') target = `/mfa?next=${encodeURIComponent(target)}`;
  }
  await writeAuditLog(
    data.user.id,
    'auth.login',
    'auth',
    data.user.id,
    { method: 'staff_password', target },
    { outcome: 'success', actorRole: profile.role, ip: clientIp }
  );

  redirect(target);
}

export async function signUp(prevState: any, formData: FormData) {
  const fullName = ((formData.get('fullName') as string) || '').trim();
  const email = ((formData.get('email') as string) || '').trim();
  const emailNormalized = email.toLowerCase();
  const password = (formData.get('password') as string) || '';
  const terms = formData.get('terms');
  const captchaToken = String(formData.get('captchaToken') || '');
  const captchaError = turnstileGate(captchaToken);
  if (captchaError) return { error: captchaError };

  if (!terms) {
    return { error: 'You must accept the Terms and Conditions to proceed' };
  }

  const validated = SignUpSchema.safeParse({ fullName, email, password });
  if (!validated.success) {
    return { error: validated.error.errors[0].message };
  }

  const clientIp = await getRequestIp();
  const ipLimit = await checkRateLimit(`auth:signup_ip:${clientIp || 'unknown'}`, 10, 600);
  if (!ipLimit.allowed) {
    await writeAuditLog(
      null,
      'auth.signup',
      'auth',
      undefined,
      { reason: 'rate_limited' },
      { outcome: 'denied', ip: clientIp }
    );
    return {
      error: ipLimit.message || 'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        full_name: fullName,
      },
      emailRedirectTo: `${process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com'}/api/auth/callback`,
      captchaToken: captchaToken || undefined,
    },
  });

  if (error) {
    const looksLikeExisting =
      error.code === 'user_already_exists' ||
      /already registered|already exists/i.test(error.message || '');

    if (looksLikeExisting) {
      await writeAuditLog(
        null,
        'auth.signup',
        'auth',
        undefined,
        { reason: 'existing_email_obfuscated' },
        { outcome: 'denied', ip: clientIp }
      );
      redirect('/verify-email');
    }

    await writeAuditLog(
      null,
      'auth.signup',
      'auth',
      undefined,
      {
        reason: error.code || 'signup_failed',
      },
      { outcome: 'failure', ip: clientIp }
    );
    return {
      error: 'Could not create your account right now. Please check your details and try again.',
    };
  }

  if (data.user) {
    // When email enumeration protection is active on an existing email,
    // Supabase returns an empty identities array; skip profile writes so we
    // never overwrite an existing role or trigger an FK error on a fake ID.
    const isExistingObfuscatedUser =
      Array.isArray(data.user.identities) && data.user.identities.length === 0;

    if (isExistingObfuscatedUser) {
      await writeAuditLog(
        null,
        'auth.signup',
        'auth',
        undefined,
        { reason: 'existing_email_obfuscated' },
        { outcome: 'denied', ip: clientIp }
      );
    } else {
      // No student INSERT policy or auth.users trigger exists in
      // supabase/migrations/, so create the profile row server-side via the
      // admin client and surface any unexpected error.
      const admin = await createAdminClient();
      const { data: existing, error: existingError } = await admin
        .from('profiles')
        .select('id')
        .eq('id', data.user.id)
        .maybeSingle();

      if (existingError) {
        return { error: 'Could not verify your profile. Please try again.' };
      }

      if (!existing) {
        const { error: profileError } = await admin.from('profiles').insert({
          id: data.user.id,
          email: data.user.email || email,
          full_name: fullName,
          role: 'student',
          is_active: true,
          email_verified: false,
        });

        if (profileError && profileError.code !== '23505') {
          await writeAuditLog(
            data.user.id,
            'auth.signup',
            'auth',
            data.user.id,
            { reason: 'profile_init_failed' },
            { outcome: 'failure', actorRole: 'student', ip: clientIp }
          );
          return {
            error:
              'Your account was created, but we could not initialize your profile. Please contact support.',
          };
        }

        await writeAuditLog(
          data.user.id,
          'auth.signup',
          'auth',
          data.user.id,
          { method: 'password' },
          { outcome: 'success', actorRole: 'student', ip: clientIp }
        );

        if (!profileError) {
          const welcomeResult = await sendWelcomeEmail(
            data.user.email || email,
            fullName,
            {
              userId: data.user.id,
              eventKey: `welcome:${data.user.id}`,
            }
          );
          if (!welcomeResult.success) {
            console.error('[auth] Welcome email failed after signup:', welcomeResult.error);
          }
        }
      }
    }
  }

  redirect('/verify-email');
}

export async function signInWithGoogle(prevState: any, formData: FormData) {
  const safeRedirect = sanitizeRedirectPath(
    formData.get('redirect'),
    '/student/dashboard'
  );

  const supabase = await createClient();
  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com';
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${appUrl}/api/auth/callback?next=${encodeURIComponent(safeRedirect)}`,
    },
  });

  if (error || !data.url) {
    return { error: 'Could not start Google sign-in. Please try again.' };
  }

  redirect(data.url);
}

export async function signOut() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const store = await cookies();
  const appSession = await verifyPayload<AppSessionPayload>(store.get(APP_SESSION_COOKIE)?.value);
  await revokeAppSession(appSession?.sid, user?.id);
  await supabase.auth.signOut();
  await clearSecurityCookies();
  await writeAuditLog(
    user?.id ?? null,
    'auth.logout',
    'auth',
    user?.id,
    undefined,
    { outcome: 'success' }
  );
  redirect('/login');
}

export async function resetPassword(prevState: any, formData: FormData) {
  const captchaToken = String(formData.get('captchaToken') || '');
  const captchaError = turnstileGate(captchaToken);
  if (captchaError) return { error: captchaError };
  const email = ((formData.get('email') as string) || '').trim();
  const emailNormalized = email.toLowerCase();

  if (!email || !email.includes('@')) {
    return { error: 'Please enter a valid email address' };
  }

  const clientIp = await getRequestIp();
  const ipKey = clientIp || 'unknown';
  const [ipLimit, acctLimit] = await Promise.all([
    checkRateLimit(`auth:reset_ip:${ipKey}`, 15, 600),
    checkRateLimit(`auth:reset_acct:${ipKey}:${(await sha256Hex(emailNormalized)).slice(0, 32)}`, 5, 600),
  ]);
  if (!ipLimit.allowed || !acctLimit.allowed) {
    await writeAuditLog(
      null,
      'auth.password_reset_requested',
      'auth',
      undefined,
      { reason: 'rate_limited' },
      { outcome: 'denied', ip: clientIp }
    );
    await securityAlert('auth-rate-limited', 'Auth rate limit triggered', 'Repeated sign-in attempts were rate limited.', null, null);
    return {
      error:
        ipLimit.message ||
        acctLimit.message ||
        'Too many attempts. Please wait a few minutes and try again.',
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    captchaToken: captchaToken || undefined,
    redirectTo: `${process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com'}/reset-password`,
  });

  await writeAuditLog(
    null,
    'auth.password_reset_requested',
    'auth',
    undefined,
    {
      reason: error ? error.code || 'reset_failed' : 'dispatched',
    },
    { outcome: error ? 'failure' : 'success', ip: clientIp }
  );

  // Generic success response prevents account enumeration even on backend lookup errors.
  return {
    success:
      'If an account matches that email address, a password reset link has been sent.',
  };
}

export async function updatePassword(prevState: any, formData?: FormData) {
  // The account page passes this action directly to <form action={...}>,
  // so React calls it with only the FormData as the first argument and
  // formData (2nd param) is undefined. Normalise so it also keeps working
  // via useActionState(prevState, formData).
  const fd = formData ?? (prevState as FormData);
  const password = (fd.get('password') as string) || '';
  const confirmPassword = (fd.get('confirmPassword') as string) || '';

  if (!password || password.length < 12) {
    return { error: 'Password must be at least 12 characters' };
  }
  if (password !== confirmPassword) {
    return { error: 'Passwords do not match' };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    await writeAuditLog(
      null,
      'auth.password_updated',
      'auth',
      undefined,
      { reason: 'unauthenticated' },
      { outcome: 'denied' }
    );
    return {
      error: 'Your session has expired. Please sign in or request a new password reset link.',
    };
  }

  const currentPassword = String(fd.get('currentPassword') || '');
  const { error } = await supabase.auth.updateUser({
    password,
    ...(currentPassword ? { current_password: currentPassword } : {}),
  } as { password: string; current_password?: string });

  if (error) {
    await writeAuditLog(
      user.id,
      'auth.password_updated',
      'auth',
      user.id,
      { reason: error.code || 'update_failed' },
      { outcome: 'failure' }
    );
    return {
      error:
        'Could not update password. Ensure it meets security requirements or request a new reset link.',
    };
  }

  await supabase.auth.signOut({ scope: 'others' });
  await securityAlert('password-updated', 'Password updated', 'An account password was updated; other sessions were revoked.', user.id, null);
  await writeAuditLog(
    user.id,
    'auth.password_updated',
    'auth',
    user.id,
    undefined,
    { outcome: 'success' }
  );

  return { success: 'Password updated successfully.' };
}
