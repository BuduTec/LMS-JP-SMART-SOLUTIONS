'use server';

import { createClient, getSupabaseConfig } from '@/lib/supabase/server';
import { resolveUserRole } from '@/lib/admin-store';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';

const SignInSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

const SignUpSchema = z.object({
  fullName: z.string().min(2, 'Full name is required'),
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export async function signIn(prevState: any, formData: FormData) {
  const email = formData.get('email') as string;
  const password = formData.get('password') as string;
  const redirectUrl = (formData.get('redirect') as string) || '/student/dashboard';

  const validated = SignInSchema.safeParse({ email, password });
  if (!validated.success) {
    return { error: validated.error.errors[0].message };
  }

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    const cookieStore = await cookies();
    cookieStore.set('jp_demo_email', email, { path: '/' });
    const role = resolveUserRole(email);
    if (redirectUrl && redirectUrl !== '/student/dashboard') {
      redirect(redirectUrl);
    }
    if (role === 'super_admin' || role === 'admin') {
      redirect('/admin/dashboard');
    }
    if (role === 'instructor') {
      redirect('/instructor/dashboard');
    }
    redirect('/student/dashboard');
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
    .select('role')
    .eq('id', data.user.id)
    .single();

  let target = redirectUrl;
  if (!redirectUrl || redirectUrl === '/student/dashboard') {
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

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    const cookieStore = await cookies();
    cookieStore.set('jp_demo_email', email, { path: '/' });
    cookieStore.set('jp_demo_name', fullName, { path: '/' });
    redirect('/student/dashboard');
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

  if (data.user) {
    await supabase.from('profiles').upsert({
      id: data.user.id,
      email: data.user.email!,
      full_name: fullName,
      role: 'student',
      is_active: true,
      email_verified: false,
    });
  }

  redirect('/verify-email');
}

export async function signInWithGoogle(prevState: any, formData: FormData) {
  const redirectUrl = (formData.get('redirect') as string) || '/student/dashboard';
  const safeRedirect =
    redirectUrl.startsWith('/') && !redirectUrl.startsWith('//')
      ? redirectUrl
      : '/student/dashboard';

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    return { error: 'Google sign-in is not available yet. Please use email and password.' };
  }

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
  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    const cookieStore = await cookies();
    cookieStore.delete('jp_demo_email');
    cookieStore.delete('jp_demo_name');
    redirect('/login');
  }

  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect('/login');
}

export async function resetPassword(prevState: any, formData: FormData) {
  const email = formData.get('email') as string;

  if (!email || !email.includes('@')) {
    return { error: 'Please enter a valid email address' };
  }

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    return { success: 'Password reset link sent! Please check your email inbox.' };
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

  const { isConfigured } = getSupabaseConfig();
  if (!isConfigured) {
    redirect('/student/dashboard');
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
