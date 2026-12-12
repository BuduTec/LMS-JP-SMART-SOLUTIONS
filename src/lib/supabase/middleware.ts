import { type NextRequest, NextResponse } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';

// Paths that are public, and thus reachable without a session.
// Everything else must have a Supabase session (route guards below).
const PUBLIC_PATHS = [
  '/',
  '/courses',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/pricing',
  '/about',
  '/contact',
  '/faq',
  '/terms',
  '/privacy',
  '/blog',
  '/privacy-policy',
];

// Prefixes for route groups that require a session.
// Any unauthenticated request here is redirected to the login page.
const PROTECTED_PREFIXES = [
  '/admin',
  '/instructor',
  '/student',
  '/checkout',
  '/assessment',
];

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.includes(pathname)) return true;
  if (pathname.startsWith('/courses/')) return true;
  if (pathname.startsWith('/blog/')) return true;
  return false;
}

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
 * - Cloudflare Stream player: iframe.videodelivery.net (frame),
 *   videodelivery.net / *.cloudflarestream.com (media/posters)
 * - Images: images.unsplash.com (default course art), Supabase storage,
 *   plus admin-controlled image_url / avatar_url values, which can point at
 *   any HTTPS host — hence `https:` on img-src (images cannot execute code).
 * - style-src keeps 'unsafe-inline': React renders style props as inline
 *   style attributes throughout the app, and styles cannot execute code.
 *   This is the same compromise the Next.js docs example uses.
 * - No X-Frame-Options header: framing is controlled by `frame-ancestors
 *   'self'` in this CSP instead (one consistent mechanism, no conflicts).
 */
function buildContentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://js.paystack.co`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://wloxgtyqwktyksgqiitu.supabase.co https://api.paystack.co",
    "frame-src 'self' https://www.youtube-nocookie.com https://iframe.videodelivery.net https://checkout.paystack.com",
    "media-src 'self' https://videodelivery.net https://*.cloudflarestream.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    'upgrade-insecure-requests',
  ].join('; ');
}

export async function updateSession(request: NextRequest) {
  // One nonce per request. It goes into the CSP response header and into
  // the request headers as x-nonce, so Next.js applies it to the inline
  // scripts it renders and server components can read it for the scripts
  // they render themselves.
  const nonce = crypto.randomUUID();
  const cspHeader = buildContentSecurityPolicy(nonce);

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

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Fail closed (audit, fixed 4 Dec 2026): when Supabase is not
  // configured the middleware must NOT pass requests through untouched —
  // the server/client/callback paths all throw in that state, so the
  // middleware did the same by silently letting unauthenticated traffic
  // reach protected routes. Deny with 503 instead. The live deployment
  // always has these variables set; this path only fires on a broken
  // deployment, where refusing traffic is the safe behaviour.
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
        cookiesToSet.forEach(({ name, value, options }) =>
          request.cookies.set(name, value)
        );
        supabaseResponse = nextResponse();
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  if (!user && PROTECTED_PREFIXES.some((p) => pathname.startsWith(p))) {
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
    if (profile?.is_active === false) {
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
      .select('id')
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
      return withCsp(notFoundResponse);
    }
  }

  return supabaseResponse;
}
