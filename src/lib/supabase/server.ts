import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';

export type SupabaseConfig = {
  url: string;
  anonKey: string;
  /** Always true: Supabase must be configured for the app to run. */
  isConfigured: true;
};

/**
 * Returns the Supabase configuration from the environment.
 *
 * Fail-closed (Academy 2.0 Phase 1, plan B3.11): there is NO fallback
 * URL or anon key. An earlier build carried a hardcoded placeholder anon
 * key that could never authenticate, so every Supabase call failed while
 * the app pretended to work. If the variables are missing, this throws
 * instead of handing callers a dead client.
 */
export function getSupabaseConfig(): SupabaseConfig {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      'Supabase is not configured: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set.'
    );
  }
  return { url, anonKey, isConfigured: true };
}

export async function createClient() {
  const cookieStore = await cookies();
  const { url, anonKey } = getSupabaseConfig();

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // setAll is called from a Server Component and cannot mutate cookies.
        }
      },
    },
  });
}

export async function createAdminClient() {
  const cookieStore = await cookies();
  const { url } = getSupabaseConfig();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) {
    throw new Error(
      'Supabase service role key is not configured: SUPABASE_SERVICE_ROLE_KEY must be set.'
    );
  }

  return createServerClient(url, serviceRoleKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {}
      },
    },
  });
}

/**
 * Public Supabase client for static pages, ISR routes, and API routes.
 * Does NOT access cookies() so it is safe to run at build time. Kept
 * synchronous on purpose: the public pages call it without await.
 */
export function createPublicClient() {
  const { url, anonKey } = getSupabaseConfig();
  return createSupabaseClient(url, anonKey);
}
