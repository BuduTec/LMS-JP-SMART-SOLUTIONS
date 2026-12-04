import { createBrowserClient } from '@supabase/ssr';

/**
 * Browser Supabase client.
 *
 * Fail-closed (Academy 2.0 Phase 1, plan B3.11): the URL and anon key
 * come only from the environment. The old hardcoded placeholder anon key
 * could never authenticate, so every call failed while the app pretended
 * to work. If the variables are missing, this throws instead of handing
 * callers a dead client.
 */
export function createClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    throw new Error(
      'Supabase is not configured: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set.'
    );
  }

  return createBrowserClient(url, anonKey);
}
