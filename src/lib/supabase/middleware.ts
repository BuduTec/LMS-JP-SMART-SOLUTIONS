import { type NextRequest, NextResponse } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { isStaffEntryPathname } from '@/lib/staff-entry';
import { APP_SESSION_COOKIE, mfaRequiredForRole, sessionLimits, signPayload, verifyPayload, type AppSessionPayload } from '@/lib/security';
import { isAppSessionRevoked } from '@/lib/app-sessions';
import { isAnalyticsEnabled, isPublicAnalyticsPath } from '@/lib/analytics';

// Prefixes for route groups that require a session.
// Any unauthenticated request here is redirected to the login page.
const PROTECTED_PREFIXES = [
  '/admin',
  '/instructor',
  '/student',
  '/checkout',
  '/assessment',
  '/mfa',
  '/account',
];

const MAINTENANCE_BYPASS_PATHS = [
  '/login',
  '/confirm',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/maintenance',
  '/robots.txt',
  '/sitemap.xml',
  '/opengraph-image',
];

const MAINTENANCE_BYPASS_PREFIXES = [
  '/api/auth',
  '/api/payments/webhook',
];

function isMaintenanceBypass(pathname: string): boolean {
  if (MAINTENANCE_BYPASS_PATHS.includes(pathname)) return true;
  if (isStaffEntryPathname(pathname)) return true;
  // Segment-boundary match: '/api/auth' must not bypass '/api/authXYZ'.
  return MAINTENANCE_BYPASS_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

// Brief module-level cache so maintenance enforcement does not add a
// platform_settings round-trip to every non-admin request. Toggling
// maintenance takes effect within the TTL.
let maintenanceCache: { value: boolean; expiresAt: number } | null = null;
const MAINTENANCE_CACHE_TTL_MS = 30_000;

/**
 * Content-Security-Policy with a per-request nonce (security fix, 11 Dec 2026).
 *
 * The old policy kept 'unsafe-inline' on script-src because Next.js inlines
 * its RSC/flight data in <script> tags and course pages inline JSON-LD.
 * The nonce replaces it: the middleware generates one nonce per request,
 * puts it in the CSP header and in the request headers as x-nonce (so
 * Next.js applies it to the inline scripts it renders), and the scripts
 * the app renders itself (JSON-LD, the Paystack loader) read it from
 * headers() / the document element.
 *
 * Hosts the app actually loads, verified from the code — add a host here
 * BEFORE introducing any new third-party embed, font, or script:
 * - Supabase (API/Auth/Storage): wloxgtyqwktyksgqiitu.supabase.co
 * - Paystack inline checkout: js.paystack.co (script), checkout.paystack.com
 *   (payment iframe), api.paystack.co (gateway API)
 * - YouTube embeds: www.youtube-nocookie.com (frame; www.youtube.com also
 *   allowed because the player document may be served/redirected from
 *   there in some regions/previews — postMessage in VideoPlayer accepts
 *   only these two exact origins and only from our own iframe)
 * - Images: images.unsplash.com (default course art), Supabase storage,
 *   plus admin-controlled image_url / avatar_url values, which can point at
 *   any HTTPS host — hence `https:` on img-src (images cannot execute code).
 * - style-src keeps 'unsafe-inline': React renders style props as inline
 *   style attributes throughout the app, and styles cannot execute code.
 *   This is the same compromise the Next.js docs example uses.
 * - No X-Frame-Options header: framing is controlled by `frame-ancestors
 *   'self'` in this CSP instead (one consistent mechanism, no conflicts).
 */
function buildContentSecurityPolicy(nonce: string, pathname: string): string {
  // GTM Phase 1 allowances: added ONLY when NEXT_PUBLIC_GTM_ID is set
  // AND this is a public analytics route, so admin/student/checkout/
  // auth responses keep the exact pre-GTM policy. Hosts are limited to
  // Google Tag Manager (script) and Google Analytics (beacons) — no
  // advertising hosts (doubleclick etc.) in Phase 1. img-src already
  // allows https:, which covers GA's image beacon fallback.
  const analyticsHosts =
    isAnalyticsEnabled() && isPublicAnalyticsPath(pathname);
  const gtmScript = analyticsHosts ? ' https://www.googletagmanager.com' : '';
  // Apex hosts are listed explicitly: a CSP wildcard such as
  // *.analytics.google.com matches subdomains only, not the apex,
  // and GA4 beacons use both forms depending on region.
  const gaConnect = analyticsHosts
    ? ' https://www.googletagmanager.com https://*.google-analytics.com https://google-analytics.com https://*.analytics.google.com https://analytics.google.com'
    : '';
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://js.paystack.co https://challenges.cloudflare.com${gtmScript}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' https://wloxgtyqwktyksgqiitu.supabase.co https://api.paystack.co https://challenges.cloudflare.com${gaConnect}`,
    "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com https://checkout.paystack.com https://challenges.cloudflare.com",
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    'upgrade-insecure-requests',
  ];

  return directives.join('; ');
}

export async function updateSession(request: NextRequest) {
  // One nonce per request. It goes into the CSP response header and into
  // the request headers as x-nonce, so Next.js applies it to the inline
  // scripts it renders and server components can read it for the scripts
  // they render themselves.
  const nonce = crypto.randomUUID();
  const cspHeader = buildContentSecurityPolicy(nonce, request.nextUrl.pathname);

  // Build the pass-through response carrying the nonce request header and
  // the CSP response header. Rebuilt whenever session cookies are
  // refreshed, so the fresh cookies are carried too.
  const nextResponse = () => {
    const headers = new Headers(request.headers);
    headers.set('x-nonce', nonce);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set('Content-Security-Policy', cspHeader);
    return response;
  };
  const withCsp = <T extends NextResponse>(response: T): T => {
    response.headers.set('Content-Security-Policy', cspHeader);
    return response;
  };
  // For responses whose *document* is not the public page the URL
  // suggests — maintenance and course-404 rewrites, and staff previews
  // of unpublished courses — the Google hosts must come back out of
  // the policy even though the request pathname is allowlisted.
  const privateCspHeader = buildContentSecurityPolicy(nonce, '/__non-public__');
  const withPrivateCsp = <T extends NextResponse>(response: T): T => {
    response.headers.set('Content-Security-Policy', privateCspHeader);
    return response;
  };

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Fail closed (audit, fixed 4 Dec 2026): when Supabase is not
  // configured the middleware must NOT pass requests through untouched.
  // Deny with 503 instead; the live deployment always has these
  // variables set, so this only fires on a broken deployment.
  if (!url || !anonKey) {
    return withCsp(
      new NextResponse(
        'Service temporarily unavailable: authentication is not configured.',
        { status: 503 }
      )
    );
  }

  let supabaseResponse = nextResponse();

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        supabaseResponse = nextResponse();
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, {
            ...options,
            sameSite: 'lax',
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production' ? true : options.secure,
          })
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  const isProtected = PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (!user && isProtected) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('redirect', pathname);
    return withCsp(NextResponse.redirect(url));
  }

  // Disabled accounts (security fix, 11 Dec 2026): a profile with
  // is_active = false has no access anywhere. Sign the session out and
  // send them to the login page. Server actions refuse them too
  // (getCaller). The profile is fetched once here and its role is reused
  // by the admin/instructor guards below.
  let profileRole: string | undefined;
  if (user) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, is_active')
      .eq('id', user.id)
      .single();
    if (!profile || profile.is_active === false) {
      await supabase.auth.signOut();
      const url = request.nextUrl.clone();
      url.pathname = '/login';
      url.searchParams.set('disabled', '1');
      const response = NextResponse.redirect(url);
      // Carry over the cleared session cookies from sign-out.
      for (const cookie of supabaseResponse.cookies.getAll()) {
        response.cookies.set(cookie);
      }
      return withCsp(response);
    }
    profileRole = profile?.role;
  }

  // Batch 9B: app-session idle/absolute/revocation + staff MFA (AAL2) gate.
  if (user && isProtected) {
    const appSession = await verifyPayload<AppSessionPayload>(request.cookies.get(APP_SESSION_COOKIE)?.value);
    if (!appSession || appSession.uid !== user.id) {
      // No valid signed app session (legacy/pre-9B session, deleted or
      // forged cookie): force one fresh sign-in so idle/absolute/revoke
      // policy cannot be bypassed by dropping the cookie.
      await supabase.auth.signOut();
      const url = request.nextUrl.clone(); url.pathname = '/login'; url.searchParams.set('timeout', '1');
      const response = NextResponse.redirect(url);
      for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
      return withCsp(response);
    }
    {
      const now = Date.now();
      const limits = sessionLimits(profileRole || appSession.role, appSession.remember);
      const expired = now - appSession.last > limits.idleMs || now - appSession.iat > limits.absoluteMs;
      const revoked = !expired ? await isAppSessionRevoked(appSession.sid) : false;
      if (expired || revoked) {
        await supabase.auth.signOut();
        const url = request.nextUrl.clone(); url.pathname = '/login'; url.searchParams.set('timeout', '1');
        const response = NextResponse.redirect(url);
        for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
        response.cookies.set(APP_SESSION_COOKIE, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 });
        return withCsp(response);
      }
      if (now - appSession.last > 5 * 60_000) {
        supabaseResponse.cookies.set(APP_SESSION_COOKIE, await signPayload({ ...appSession, last: now }), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', ...(appSession.remember ? { maxAge: Math.floor(limits.absoluteMs / 1000) } : {}) });
      }
    }
    if ((pathname.startsWith('/admin') || pathname.startsWith('/instructor')) && mfaRequiredForRole(profileRole)) {
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel !== 'aal2') {
        const url = request.nextUrl.clone(); url.pathname = '/mfa'; url.searchParams.set('next', pathname);
        const response = NextResponse.redirect(url);
        for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
        return withCsp(response);
      }
    }
  }

  // Maintenance mode (Batch 5, F): when platform_settings.maintenance_mode is
  // enabled, non-admin traffic receives HTTP 503 (maintenance screen or JSON
  // on /api/*). Admins / super_admins, auth routes, and payment webhooks pass
  // through so administrators are never locked out and pending webhooks settle.
  const isAdminUser = profileRole === 'admin' || profileRole === 'super_admin';
  if (!isAdminUser && !isMaintenanceBypass(pathname)) {
    let maintenanceMode: boolean;
    if (maintenanceCache && maintenanceCache.expiresAt > Date.now()) {
      maintenanceMode = maintenanceCache.value;
    } else {
      const { data: settingsRow, error: settingsError } = await supabase
        .from('platform_settings')
        .select('maintenance_mode')
        .eq('id', 1)
        .maybeSingle();
      if (settingsError) {
        // Fail open (a settings read failure must not take the whole
        // platform down), but never silently.
        console.error('maintenance_mode check failed', settingsError);
        maintenanceMode = false;
      } else {
        maintenanceMode = settingsRow?.maintenance_mode === true;
        maintenanceCache = {
          value: maintenanceMode,
          expiresAt: Date.now() + MAINTENANCE_CACHE_TTL_MS,
        };
      }
    }

    if (maintenanceMode) {
      if (pathname.startsWith('/api/')) {
        const apiRes = NextResponse.json(
          { error: 'Platform is currently undergoing scheduled maintenance.' },
          { status: 503, headers: { 'Retry-After': '600' } }
        );
        for (const cookie of supabaseResponse.cookies.getAll()) {
          apiRes.cookies.set(cookie);
        }
        return withCsp(apiRes);
      }

      const headers = new Headers(request.headers);
      headers.set('x-nonce', nonce);
      const maintenanceUrl = request.nextUrl.clone();
      maintenanceUrl.pathname = '/maintenance';
      const maintenanceRes = NextResponse.rewrite(maintenanceUrl, {
        request: { headers },
        status: 503,
      });
      for (const cookie of supabaseResponse.cookies.getAll()) {
        maintenanceRes.cookies.set(cookie);
      }
      maintenanceRes.headers.set('Retry-After', '600');
      return withPrivateCsp(maintenanceRes);
    }
  }

  if (user && (pathname.startsWith('/admin') || pathname.startsWith('/instructor'))) {
    const role = profileRole;

    if (pathname.startsWith('/admin') && role !== 'admin' && role !== 'super_admin') {
      const url = request.nextUrl.clone();
      url.pathname = '/student/dashboard';
      return withCsp(NextResponse.redirect(url));
    }

    if (
      pathname.startsWith('/instructor') &&
      role !== 'instructor' &&
      role !== 'admin' &&
      role !== 'super_admin'
    ) {
      const url = request.nextUrl.clone();
      url.pathname = '/student/dashboard';
      return withCsp(NextResponse.redirect(url));
    }
  }

  // Real 404 for invisible course slugs (pen test PT-5, fixed 4 Dec 2026).
  // WHY the page-level notFound() cannot do this: src/app/loading.tsx and
  // src/app/(public)/loading.tsx wrap the course page in Suspense
  // boundaries, so the shell streams with HTTP 200 before the page (or its
  // generateMetadata) ever evaluates notFound(); the not-found UI then
  // arrives later via the RSC stream, but the status is already 200.
  // The decision therefore has to happen before any rendering starts.
  // The check uses the same user-scoped client as the page, so RLS applies
  // identically: anonymous visitors and students see published courses only
  // (unpublished or nonexistent slugs 404), while admins and the course's
  // own instructor still see the row and pass through to the preview.
  // On a database error we fail open to the page, whose own notFound()
  // still renders the not-found UI (with a 200 status in that rare path).
  const courseSlugMatch = pathname.match(/^\/courses\/([^/]+)$/);
  if (courseSlugMatch) {
    const { data: courseRow, error: courseError } = await supabase
      .from('courses')
      .select('id, status')
      .eq('slug', courseSlugMatch[1])
      .maybeSingle();

    if (!courseError && !courseRow) {
      // Rewrite to a path with no route: Next renders the root
      // not-found.tsx for it with a real 404, while the browser URL stays
      // on the requested course slug. Middleware runs once per request, so
      // the rewrite cannot loop. The original query string is preserved
      // (it carries the RSC marker on client-side navigations).
      const notFoundUrl = request.nextUrl.clone();
      notFoundUrl.pathname = '/__not-found__';
      const notFoundResponse = NextResponse.rewrite(notFoundUrl);
      // Carry over any session cookies refreshed above.
      for (const cookie of supabaseResponse.cookies.getAll()) {
        notFoundResponse.cookies.set(cookie);
      }
      return withPrivateCsp(notFoundResponse);
    }
    if (
      courseError ||
      !courseRow ||
      (courseRow.status !== 'published' && courseRow.status !== 'coming_soon')
    ) {
      // Staff preview of a draft/archived course (or a lookup error,
      // where visibility is unproven): the page may render for the
      // previewer, but GTM must not load and leak the unpublished
      // slug/price, so the Google CSP hosts are stripped. The course
      // page likewise withholds its view_item event in this state.
      supabaseResponse.headers.set('Content-Security-Policy', privateCspHeader);
    }
  }

  return supabaseResponse;
}
