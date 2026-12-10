import { createAdminClient } from '@/lib/supabase/server';

/**
 * Small server-side rate limiter backed by the rate_limit_events table
 * (migration 20261211000001, security fix 11 Dec 2026).
 *
 * One row per attempt. Rows older than the window are pruned on each
 * check. Insert-then-count, so a burst of concurrent attempts cannot
 * all slip under the limit the way a count-then-insert check would let
 * them.
 *
 * Fail-open on limiter errors: a broken limiter must not block checkout
 * or discount checks. The failure is logged so it is visible.
 */
export async function checkRateLimit(
  key: string,
  maxAttempts: number,
  windowSeconds: number
): Promise<{ allowed: boolean; message?: string }> {
  try {
    const adminSupabase = await createAdminClient();
    const windowStart = new Date(Date.now() - windowSeconds * 1000).toISOString();

    // Prune stale rows for this key so the table does not grow forever.
    await adminSupabase
      .from('rate_limit_events')
      .delete()
      .eq('key', key)
      .lt('created_at', windowStart);

    await adminSupabase.from('rate_limit_events').insert({ key });

    const { count } = await adminSupabase
      .from('rate_limit_events')
      .select('id', { count: 'exact', head: true })
      .eq('key', key)
      .gte('created_at', windowStart);

    if ((count ?? 0) > maxAttempts) {
      return {
        allowed: false,
        message: 'Too many attempts. Please wait a few minutes and try again.',
      };
    }
    return { allowed: true };
  } catch (err) {
    console.error('Rate limit check failed:', err);
    return { allowed: true };
  }
}
