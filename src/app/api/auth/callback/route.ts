import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { type NextRequest, NextResponse } from 'next/server';
import { createAdminClient, getSupabaseConfig } from '@/lib/supabase/server';
import { sendWelcomeEmail } from '@/lib/email';
import { normalizeIpAddress, writeAuditLog } from '@/lib/audit';

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get('code');
  const requestedNext = requestUrl.searchParams.get('next') ?? '/student/dashboard';
  // Only allow relative paths (never protocol-relative or absolute URLs).
  const next =
    requestedNext === requestedNext.trim() &&
    !/[\u0000-\u001f\u007f\\\s]/.test(requestedNext) &&
    requestedNext.startsWith('/') &&
    !requestedNext.startsWith('//') &&
    !/^\/%(2f|5c)/i.test(requestedNext)
      ? requestedNext
      : '/student/dashboard';
  const clientIp = normalizeIpAddress(
    request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip')
  );

  if (code) {
    // Fail-closed config (Phase 1, plan B3.11): the Supabase URL and anon
    // key come only from the environment. The old hardcoded placeholder
    // anon key could never authenticate, so the exchange always failed
    // when the variables were missing. If they are not set, send the user
    // back to login with an error instead of exchanging against a dead key.
    let supabaseUrl: string;
    let supabaseAnonKey: string;
    try {
      const config = getSupabaseConfig();
      supabaseUrl = config.url;
      supabaseAnonKey = config.anonKey;
    } catch {
      return NextResponse.redirect(new URL('/login?error=auth-code-error', requestUrl.origin));
    }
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
      let landing = next;
      let auditUserId: string | null = null;
      let auditRole: string | undefined;
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (user?.id && user.email) {
          const admin = await createAdminClient();
          const { data: existing } = await admin
            .from('profiles')
            .select('id, role, is_active')
            .eq('id', user.id)
            .single();
          auditUserId = user.id;
          auditRole = existing?.role ?? 'student';
          if (next === '/student/dashboard') {
            if (existing?.role === 'admin' || existing?.role === 'super_admin') landing = '/admin/dashboard';
            else if (existing?.role === 'instructor') landing = '/instructor/dashboard';
          }
          if (!existing) {
            const fullName =
              (user.user_metadata?.full_name as string | undefined) ||
              (user.user_metadata?.name as string | undefined) ||
              user.email.split('@')[0];
            const { error: insertError } = await admin.from('profiles').insert({
              id: user.id,
              email: user.email,
              full_name: fullName,
              role: 'student',
              is_active: true,
              email_verified: true,
            });
            if (!insertError) {
              const welcomeResult = await sendWelcomeEmail(user.email, fullName, {
                userId: user.id,
                eventKey: `welcome:${user.id}`,
              });
              if (!welcomeResult.success) {
                console.error(
                  '[auth/callback] Welcome email failed after OAuth signup:',
                  welcomeResult.error
                );
              }
            }
          }
        }
      } catch {
        // Profile creation is best-effort here; the session itself is valid
        // and the student area only requires an authenticated user.
      }
      await writeAuditLog(auditUserId, 'auth.oauth_callback', 'auth', auditUserId ?? undefined,
        { method: 'oauth', target: landing },
        { outcome: 'success', actorRole: auditRole, ip: clientIp });
      const response = NextResponse.redirect(new URL(landing, requestUrl.origin));
      cookiesToSetOnResponse.forEach(({ name, value, options }) =>
        response.cookies.set(name, value, { ...options, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' ? true : options?.secure })
      );
      return response;
    }
  }

  await writeAuditLog(null, 'auth.oauth_callback', 'auth', undefined,
    { method: 'oauth', reason: code ? 'exchange_failed' : 'missing_code' },
    { outcome: 'failure', ip: clientIp });
  return NextResponse.redirect(new URL('/login?error=auth-code-error', requestUrl.origin));
}
