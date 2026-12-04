import { type NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';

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
      setAll(cookiesToSet) {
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

  return supabaseResponse;
}
