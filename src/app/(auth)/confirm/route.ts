import { type NextRequest, NextResponse } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import type { EmailOtpType } from '@supabase/supabase-js';
import { createAdminClient, getSupabaseConfig } from '@/lib/supabase/server';
import { APP_SESSION_COOKIE, sessionLimits, sha256Hex, signPayload } from '@/lib/security';
import { normalizeIpAddress, writeAuditLog } from '@/lib/audit';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const token_hash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;
  const rawNext = searchParams.get('next');
  const next =
    rawNext &&
    rawNext === rawNext.trim() &&
    !/[\u0000-\u001f\u007f\\\s]/.test(rawNext) &&
    rawNext.startsWith('/') &&
    !rawNext.startsWith('//') &&
    !/^\/%(2f|5c)/i.test(rawNext)
      ? rawNext
      : '/student/dashboard';

  const redirectTo = new URL(next, request.nextUrl.origin);

  if (token_hash && type) {
    // Fail closed (audit, 7 Dec 2026): getSupabaseConfig() throws when
    // the variables are missing. The old code fell back to a hardcoded
    // project URL and a placeholder anon key that can never authenticate,
    // so every confirmation failed with a misleading error instead of a
    // clear configuration error. That fallback is deleted.
    const { url, anonKey } = getSupabaseConfig();
    // Session cookies from verifyOtp must be forwarded onto the
    // redirect response, or the user lands logged out (the old code
    // only set them on the request, which is discarded).
    const cookiesToForward: { name: string; value: string; options: CookieOptions }[] = [];
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          cookiesToSet.forEach((cookie) => {
            request.cookies.set(cookie.name, cookie.value);
            cookiesToForward.push(cookie);
          });
        },
      },
    });

    const { error } = await supabase.auth.verifyOtp({
      type,
      token_hash,
    });

    const clientIp = normalizeIpAddress(
      request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip')
    );
    await writeAuditLog(null, 'auth.email_confirmed', 'auth', undefined,
      { type, reason: error ? 'verify_failed' : undefined },
      { outcome: error ? 'failure' : 'success', ip: clientIp });
    if (!error) {
      const { data: { user } } = await supabase.auth.getUser();
      let role = 'student';
      if (user) {
        try {
          const admin = await createAdminClient();
          const { data: profile } = await admin.from('profiles').select('role,is_active').eq('id', user.id).maybeSingle();
          if (!profile || profile.is_active === false) {
            return NextResponse.redirect(new URL('/login?disabled=1', request.nextUrl.origin));
          }
          role = profile.role || 'student';
        } catch { /* profile check best-effort; middleware re-checks */ }
      }
      const response = NextResponse.redirect(redirectTo);
      if (user) {
        const now = Date.now();
        const payload = { sid: crypto.randomUUID(), uid: user.id, iat: now, last: now, remember: false, role };
        response.cookies.set(APP_SESSION_COOKIE, await signPayload(payload), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });
        try { const admin = await createAdminClient(); await admin.from('app_sessions' as never).insert({ id_hash: await sha256Hex(payload.sid), user_id: user.id, role, remember_me: false, ip_address: clientIp, user_agent: request.headers.get('user-agent')?.slice(0, 500), expires_at: new Date(now + sessionLimits(role, false).absoluteMs).toISOString(), last_seen_at: new Date(now).toISOString() } as never); } catch {}
      }
      cookiesToForward.forEach(({ name, value, options }) =>
        response.cookies.set(name, value, { ...options, sameSite: 'lax', httpOnly: true, secure: process.env.NODE_ENV === 'production' ? true : options.secure })
      );
      return response;
    }
  }

  // Return the user to an error page with instructions. Build the URL
  // properly: assigning '/login?error=...' to pathname encoded the '?'
  // and produced a 404 path.
  return NextResponse.redirect(
    new URL('/login?error=email-confirmation-failed', request.nextUrl.origin)
  );
}
