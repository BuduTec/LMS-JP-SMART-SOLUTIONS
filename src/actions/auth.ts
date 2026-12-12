'use server';

import { createClient, createAdminClient } from '@/lib/supabase/server';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { sendWelcomeEmail } from '@/lib/email';

const SignInSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

/**
 * Only same-origin absolute paths may be used as a post-login redirect.
 * Rejects protocol-relative (//evil.com), backslash tricks (/\evil.com),
 * absolute/cross-origin URLs, encoded leading slashes, whitespace and
 * control characters. Anything rejected falls back to the dashboard,
 * where role-based landing still applies.
 */
function sanitizeRedirectPath(value: unknown): string {
  const fallback = '/student/dashboard';
  if (typeof value !== 'string' || value.length === 0) return fallback;
  if (value !== value.trim()) return fallback;
  if (/[\u0000-\u001f\u007f\\\s]/.test(value)) return fallback;
  if (!value.startsWith('/')) return fallback;
  if (value.startsWith('//')) return fallback;
  if (/^\/%(2f|5c)/i.test(value)) return fallback;
  return value;
}

const SignUpSchema = z.object({
  fullName: z.string().min(2, 'Full name is required'),
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export async function signIn(prevState: any, formData: FormData) {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const redirectUrl = sanitizeRedirectPath(formData.get('redirect'));

  const validated = SignInSchema.safeParse({ email, password });
  if (!validated.success) {
    return { error: validated.error.errors[0].message };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    return { error: error.message };
  }

  // Determine user role for redirection
  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_active')
    .eq('id', data.user.id)
    .single();

  // Disabled accounts (security fix, 11 Dec 2026): refuse sign-in.
  if (profile?.is_active === false) {
    await supabase.auth.signOut();
    return { error: 'Your account has been disabled. Please contact support.' };
  }

  let target = redirectUrl;
  if (redirectUrl === '/student/dashboard') {
    if (profile?.role === 'admin' || profile?.role === 'super_admin') {
      target = '/admin/dashboard';
    } else if (profile?.role === 'instructor') {
      target = '/instructor/dashboard';
    } else {
      target = '/student/dashboard';
    }
  }

  redirect(target);
}

export async function signUp(prevState: any, formData: FormData) {
  const fullName = formData.get('fullName') as string;
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const terms = formData.get('terms');

  if (!terms) {
    return { error: 'You must accept the Terms and Conditions to proceed' };
  }

  const validated = SignUpSchema.safeParse({ fullName, email, password });
  if (!validated.success) {
    return { error: validated.error.errors[0].message };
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
    },
  });

  if (error) {
    return { error: error.message };
  }

  // No auth.users trigger exists in the migrations (checked: only the
  // profiles FK references auth.users), and students have no INSERT
  // policy on profiles, so the old client upsert silently failed.
  // Create the profile server-side with the admin client instead.
  // Role is hard-coded 'student' and the id/email come from the auth
  // response, never from form input, so this cannot escalate privilege.
  // An obfuscated existing-user response (identities empty) is skipped:
  // that account already has its profile and must not be touched.
  if (data.user && data.user.identities?.length !== 0) {
    try {
      const admin = await createAdminClient();
      const { error: profileError } = await admin.from('profiles').insert({
        id: data.user.id,
        email: data.user.email ?? email,
        full_name: fullName,
        role: 'student',
        is_active: true,
        email_verified: false,
      });
      // 23505 = profile already exists; anything else is surfaced.
      if (profileError && profileError.code !== '23505') {
        return { error: profileError.message || 'Could not create your profile. Please try again.' };
      }
      if (!profileError) {
        const welcomeResult = await sendWelcomeEmail(
          data.user.email ?? email,
          fullName,
          { userId: data.user.id, eventKey: `welcome:${data.user.id}` }
        );
        if (!welcomeResult.success) {
          console.error('[auth] Welcome email failed after signup:', welcomeResult.error);
        }
      }
    } catch {
      return { error: 'Could not create your profile. Please try again.' };
    }
  }

  redirect('/verify-email');
}

export async function signInWithGoogle(prevState: any, formData: FormData) {
  const safeRedirect = sanitizeRedirectPath(formData.get('redirect'));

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
    return { error: error?.message || 'Could not start Google sign-in. Please try again.' };
  }

  redirect(data.url);
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/login');
}

export async function resetPassword(prevState: any, formData: FormData) {
  const email = formData.get('email') as string;

  if (!email || !email.includes('@')) {
    return { error: 'Please enter a valid email address' };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${process.env.NEXT_PUBLIC_APP_URL || 'https://academy.jpsmartsolutions.com'}/reset-password`,
  });

  if (error) {
    return { error: error.message };
  }

  return { success: 'Password reset link sent! Please check your email inbox.' };
}

export async function updatePassword(prevState: any, formData?: FormData) {
  // The account page passes this action directly to <form action={...}>,
  // so React calls it with only the FormData as the first argument and
  // formData (2nd param) is undefined. Normalise so it also keeps working
  // via useActionState(prevState, formData).
  const fd = formData ?? (prevState as FormData);
  const password = fd.get('password') as string;
  const confirmPassword = fd.get('confirmPassword') as string;

  if (!password || password.length < 6) {
    return { error: 'Password must be at least 6 characters' };
  }
  if (password !== confirmPassword) {
    return { error: 'Passwords do not match' };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({
    password,
  });

  if (error) {
    return { error: error.message };
  }

  return { success: 'Password updated successfully.' };
}
