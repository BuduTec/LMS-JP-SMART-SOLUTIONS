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
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, {
              ...options,
              sameSite: 'lax',
              httpOnly: true,
              secure: process.env.NODE_ENV === 'production' ? true : options.secure,
            })
          );
        } catch {
          // setAll is called from a Server Component and cannot mutate cookies.
        }
      },
    },
  });
}

/**
 * Privileged server-only client (Batch 8 root-cause fix, 12 Dec 2026).
 *
 * MUST NOT use createServerClient with the request cookies: the SSR client
 * attaches the signed-in user's session as the Authorization header, so
 * PostgREST evaluates RLS as that authenticated user instead of the
 * service_role/secret key. That is why audit_logs inserts passed (admin
 * FOR ALL policy) while email_deliveries inserts were denied (admin
 * SELECT-only policy) even with a valid sb_secret key.
 *
 * Plain supabase-js client, no cookies, no session persistence/refresh:
 * every request carries only the secret key and bypasses RLS as intended.
 * Callers must do their own authorisation checks before using it — audited
 * 12 Dec 2026: no caller depends on this client carrying a user session
 * (all .auth.* calls use the regular cookie client).
 */
export async function createAdminClient() {
  const { url } = getSupabaseConfig();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) {
    throw new Error(
      'Supabase service role key is not configured: SUPABASE_SERVICE_ROLE_KEY must be set.'
    );
  }

  return createSupabaseClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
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
