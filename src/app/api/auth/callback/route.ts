import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  const requestedNext = requestUrl.searchParams.get('next') ?? '/student/dashboard';
  // Only allow relative paths (never protocol-relative or absolute URLs).
  const next =
    requestedNext.startsWith('/') && !requestedNext.startsWith('//')
      ? requestedNext
      : '/student/dashboard';

  if (code) {
    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || 'https://wloxgtyqwktyksgqiitu.supabase.co';
    const supabaseAnonKey =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Indsb3hndHlxd2t0eWtzZ3FpaXR1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3MzA1MDg4MDAsImV4cCI6MjA0NjA4NDgwMH0.placeholder-anon-key';
    // Cookies set by exchangeCodeForSession must be attached to the redirect
    // response. In a route handler, request.cookies.set() only mutates the
    // in-memory request object and never reaches the browser, so the session
    // is established server-side but the browser never receives it and the
    // middleware then redirects back to /login with no session.
    const cookiesToSetOnResponse: Array<{
      name: string;
      value: string;
      options?: Parameters<NextResponse['cookies']['set']>[2];
    }> = [];
    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach(({ name, value, options }) => {
            request.cookies.set(name, value);
            cookiesToSetOnResponse.push({ name, value, options });
          });
        },
      },
    });

    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // OAuth sign-ins bypass the email sign-up form, so make sure the user
      // has a profile row (same shape as email sign-up creates). Only insert
      // when none exists, so an existing role is never overwritten.
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (user?.id && user.email) {
          const admin = await createAdminClient();
          const { data: existing } = await admin
            .from('profiles')
            .select('id')
            .eq('id', user.id)
            .single();
          if (!existing) {
            const fullName =
              (user.user_metadata?.full_name as string | undefined) ||
              (user.user_metadata?.name as string | undefined) ||
              user.email.split('@')[0];
            await admin.from('profiles').insert({
              id: user.id,
              email: user.email,
              full_name: fullName,
              role: 'student',
              is_active: true,
              email_verified: true,
            });
          }
        }
      } catch {
        // Profile creation is best-effort here; the session itself is valid
        // and the student area only requires an authenticated user.
      }
      const response = NextResponse.redirect(new URL(next, requestUrl.origin));
      cookiesToSetOnResponse.forEach(({ name, value, options }) =>
        response.cookies.set(name, value, options)
      );
      return response;
    }
  }

  // Return the user to an error page or login with instructions
  return NextResponse.redirect(new URL('/login?error=auth-code-error', requestUrl.origin));
}
