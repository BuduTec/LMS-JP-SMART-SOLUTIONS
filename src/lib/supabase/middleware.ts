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

export async function updateSession(request: NextRequest) {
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
    return new NextResponse(
      'Service temporarily unavailable: authentication is not configured.',
      { status: 503 }
    );
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value, options }) =>
          request.cookies.set(name, value)
        );
        supabaseResponse = NextResponse.next({ request });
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
    return NextResponse.redirect(url);
  }

  if (user && (pathname.startsWith('/admin') || pathname.startsWith('/instructor'))) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();
    const role = profile?.role;

    if (pathname.startsWith('/admin') && role !== 'admin' && role !== 'super_admin') {
      const url = request.nextUrl.clone();
      url.pathname = '/student/dashboard';
      return NextResponse.redirect(url);
    }

    if (
      pathname.startsWith('/instructor') &&
      role !== 'instructor' &&
      role !== 'admin' &&
      role !== 'super_admin'
    ) {
      const url = request.nextUrl.clone();
      url.pathname = '/student/dashboard';
      return NextResponse.redirect(url);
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
      return notFoundResponse;
    }
  }

  return supabaseResponse;
}
